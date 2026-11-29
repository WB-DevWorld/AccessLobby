import java.io.*;
import java.net.URI;
import java.net.http.*;
import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.util.*;
import java.util.regex.*;
import java.util.zip.*;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.*;

/** Builds the complete owned distribution; it never replaces vendor-image JARs. */
public final class BuildSource {
    private final Properties pins = new Properties();
    private final Properties evidence = new Properties();
    private final Path inputs, work, proof;
    private Path source;
    private final HttpClient http = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).build();

    BuildSource(Path properties, Path work) throws Exception {
        try (var in = Files.newInputStream(properties)) { pins.load(in); }
        this.inputs = properties.toAbsolutePath().getParent();
        this.work = work.toAbsolutePath();
        this.proof = this.work.resolve("proof");
        Files.createDirectories(proof);
        evidence.setProperty("contract", "accesslobby.keycloak-owned-source-build.v1");
        evidence.setProperty("upstreamCommit", p("source.commit"));
        evidence.setProperty("derivativeVersion", p("derivative.version"));
        evidence.setProperty("runtimeAccepted", "false");
        evidence.setProperty("vulnerabilityScanAccepted", "false");
    }

    private String p(String key) {
        String value = pins.getProperty(key);
        if (value == null || value.isBlank()) throw new IllegalArgumentException("missing_pin: " + key);
        return value;
    }

    private static String hash(byte[] content) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(content));
    }

    private static String hash(Path path) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = Files.newInputStream(path)) {
            byte[] buffer = new byte[1024 * 1024];
            for (int count; (count = in.read(buffer)) >= 0;) digest.update(buffer, 0, count);
        }
        return HexFormat.of().formatHex(digest.digest());
    }

    private static void requireHash(Path path, String expected) throws Exception {
        if (!hash(path).equals(expected)) throw new IllegalStateException("input_hash_mismatch: " + path.getFileName());
    }

    private Path fetch(String prefix) throws Exception {
        Path target = work.resolve(p(prefix + ".filename"));
        if (!Files.exists(target)) {
            URI uri = URI.create(p(prefix + ".url"));
            if (!uri.getScheme().equals("https")) throw new IllegalArgumentException("https_required");
            HttpRequest request = HttpRequest.newBuilder(uri).timeout(java.time.Duration.ofMinutes(5)).GET().build();
            var response = http.send(request, HttpResponse.BodyHandlers.ofInputStream());
            if (response.statusCode() != 200) {
                response.body().close();
                throw new IOException("upstream_fetch_failed: " + prefix + " HTTP " + response.statusCode());
            }
            Path temporary = target.resolveSibling(target.getFileName() + ".partial");
            try (var body = response.body(); var out = Files.newOutputStream(temporary, StandardOpenOption.CREATE_NEW)) {
                body.transferTo(out);
            }
            requireHash(temporary, p(prefix + ".sha256"));
            Files.move(temporary, target);
        }
        requireHash(target, p(prefix + ".sha256"));
        return target;
    }

    private void save(String phase) throws Exception {
        evidence.setProperty("phase", phase);
        try (var out = Files.newOutputStream(proof.resolve("source-build.properties"))) {
            evidence.store(out, "Observed build evidence; production acceptance remains separate");
        }
    }

    private void run(Path directory, String name, List<String> command) throws Exception {
        save(name + "_running");
        System.out.println("AccessLobby owned source build: " + name);
        var builder = new ProcessBuilder(command).directory(directory.toFile()).redirectErrorStream(true);
        builder.environment().put("MAVEN_USER_HOME", work.resolve("maven-user-home").toString());
        Process process = builder.start();
        try (var input = process.getInputStream(); var log = Files.newOutputStream(proof.resolve(name + ".log"))) {
            byte[] buffer = new byte[65536];
            for (int count; (count = input.read(buffer)) >= 0;) {
                log.write(buffer, 0, count);
                System.out.write(buffer, 0, count);
            }
        }
        int exit = process.waitFor();
        evidence.setProperty(name + ".exit", Integer.toString(exit));
        evidence.setProperty(name + ".logSha256", hash(proof.resolve(name + ".log")));
        save(name + (exit == 0 ? "_passed" : "_failed"));
        if (exit != 0) throw new IllegalStateException("required_command_failed: " + name + " exit=" + exit);
    }

    private void maven(String name, String... arguments) throws Exception {
        var command = new ArrayList<>(List.of("./mvnw", "-B", "-ntp", "-C", "-Dmaven.repo.local=" + work.resolve("maven-repository")));
        command.addAll(List.of(arguments));
        run(source, name, command);
    }

    private static void unzip(Path archive, Path destination) throws Exception {
        try (var zip = new ZipInputStream(Files.newInputStream(archive))) {
            for (ZipEntry entry; (entry = zip.getNextEntry()) != null;) {
                Path path = destination.resolve(entry.getName()).normalize();
                if (!path.startsWith(destination)) throw new IOException("archive_path_escape");
                if (entry.isDirectory()) { Files.createDirectories(path); continue; }
                Files.createDirectories(path.getParent());
                try (var out = Files.newOutputStream(path, StandardOpenOption.CREATE_NEW)) { zip.transferTo(out); }
            }
        }
    }

    private void prepare() throws Exception {
        if (!System.getProperty("java.version").equals(p("jdk.version"))) throw new IllegalStateException("jdk_version_mismatch");
        evidence.setProperty("jdk.version", System.getProperty("java.version"));
        evidence.setProperty("jdk.runtimeVersion", System.getProperty("java.runtime.version"));
        Path archive = fetch("source");
        evidence.setProperty("sourceArchiveSha256", hash(archive));
        source = work.resolve(p("source.directory"));
        if (Files.exists(source)) throw new IllegalStateException("fresh_source_directory_required");
        run(work, "extract-source", List.of("tar", "-xzf", archive.toString(), "--directory", work.toString()));
        requireHash(source.resolve("pom.xml"), p("pom.baseline.sha256"));
        requireHash(source.resolve("quarkus/runtime/pom.xml"), p("runtime.pom.sha256"));
        requireHash(source.resolve(".mvn/wrapper/maven-wrapper.properties"), p("wrapper.properties.sha256"));
        requireHash(source.resolve("LICENSE.txt"), p("license.sha256"));
        Path loader = source.resolve(".mvn/extensions.xml");
        requireHash(loader, p("extensions.upstream.sha256"));
        Files.copy(loader, proof.resolve("upstream-extensions.xml"));
        requireHash(inputs.resolve("extensions.cold.xml"), p("extensions.cold.sha256"));
        Files.copy(inputs.resolve("extensions.cold.xml"), loader, StandardCopyOption.REPLACE_EXISTING);
        evidence.setProperty("coldBuildDelta", "optional cache loader omitted; all project plugins/tests unchanged");
        evidence.setProperty("extensions.upstream.sha256", p("extensions.upstream.sha256"));
        evidence.setProperty("extensions.cold.sha256", hash(loader));
        Path mavenZip = fetch("maven");
        Path unpack = work.resolve("maven-unpack");
        unzip(mavenZip, unpack);
        Path mavenHome = work.resolve("maven-user-home/wrapper/dists/apache-maven-3.9.16/" + Integer.toHexString(p("maven.url").hashCode()));
        Files.createDirectories(mavenHome.getParent());
        Files.move(unpack.resolve("apache-maven-3.9.16"), mavenHome);
        Files.setPosixFilePermissions(mavenHome.resolve("bin/mvn"), PosixFilePermissions.fromString("rwxr-xr-x"));
        evidence.setProperty("mavenArchiveSha256", hash(mavenZip));
        maven("wrapper-version", "--version");
    }

    private static Document xml(Path path) throws Exception {
        var factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
        return factory.newDocumentBuilder().parse(path.toFile());
    }

    private static Element child(Element parent, String name) {
        for (Node node = parent.getFirstChild(); node != null; node = node.getNextSibling())
            if (node instanceof Element element && name.equals(element.getLocalName())) return element;
        throw new IllegalStateException("missing_effective_pom_field: " + name);
    }

    private static void checkEffectivePom(Path path, String guava, String failure) throws Exception {
        Element root = xml(path).getDocumentElement();
        Element dependencies = child(child(root, "dependencyManagement"), "dependencies");
        var actual = new HashMap<String, String>();
        for (Node node = dependencies.getFirstChild(); node != null; node = node.getNextSibling()) {
            if (!(node instanceof Element dependency)) continue;
            if (child(dependency, "groupId").getTextContent().equals("com.google.guava"))
                actual.put(child(dependency, "artifactId").getTextContent(), child(dependency, "version").getTextContent());
        }
        if (!guava.equals(actual.get("guava")) || !failure.equals(actual.get("failureaccess")))
            throw new IllegalStateException("effective_pom_dependency_mismatch: " + path.getFileName());
    }

    private record TreeSelection(Map<String, Set<String>> selections, Set<String> resolved, Set<String> omitted) {}

    private static TreeSelection readTree(Path path) throws Exception {
        var actual = new TreeMap<String, Set<String>>();
        var resolved = new TreeSet<String>();
        var omitted = new TreeSet<String>();
        Pattern coordinates = Pattern.compile("(?<![A-Za-z0-9_.:+-])com\\.google\\.guava:(guava|failureaccess)(?![A-Za-z0-9_.-])([^\\s()\\[\\]]*)");
        for (String line : Files.readAllLines(path)) {
            Matcher coordinate = coordinates.matcher(line);
            while (coordinate.find()) {
                if (line.contains("omitted for")) omitted.add(coordinate.group());
                else {
                    resolved.add(coordinate.group());
                    String tail = coordinate.group(2);
                    String selection = tail.startsWith(":") && tail.length() > 1
                        ? tail.substring(1) : "invalid-coordinate";
                    actual.computeIfAbsent(coordinate.group(1), k -> new TreeSet<>()).add(selection);
                }
            }
        }
        return new TreeSelection(actual, resolved, omitted);
    }

    private static String boundedValues(Set<String> values, boolean coordinates) {
        if (values == null || values.isEmpty()) return "[absent]";
        var safe = new ArrayList<String>();
        for (String value : values.stream().sorted().limit(6).toList()) {
            String allowed = coordinates ? "[A-Za-z0-9_.:+-]{1,160}" : "[A-Za-z0-9][A-Za-z0-9._+:-]{0,95}";
            safe.add(value.matches(allowed) ? value : "[redacted-invalid-value]");
        }
        if (values.size() > 6) safe.add("truncated:" + (values.size() - 6));
        return safe.toString();
    }

    private static String classification(Set<String> actual, String expected) {
        if (expected == null) return actual == null || actual.isEmpty() ? "expected-absent" : "unexpected-present";
        if (actual == null || actual.isEmpty()) return "missing";
        return Set.of(expected).equals(actual) ? "expected" : "unexpected";
    }

    private static String expectedFailure(String module, String failure) {
        if (module.equals("runtime")) return null;
        if (module.equals("deployment")) return "jar:" + failure + ":test";
        throw new IllegalArgumentException("unknown_dependency_graph_role");
    }

    private static String treeSummary(Path path, String guava, String failure, String module) throws Exception {
        TreeSelection selection = readTree(path);
        String expectedGuava = "jar:" + guava + ":compile";
        String expectedFailure = expectedFailure(module, failure);
        String file = path.getFileName().toString();
        if (!file.matches("[A-Za-z0-9._-]{1,96}")) file = "[redacted-invalid-name]";
        return "moduleFile=" + file + " treeSha256=" + hash(path)
            + " graphRole=" + module
            + " guavaState=" + classification(selection.selections().get("guava"), expectedGuava)
            + " expectedGuava=" + boundedValues(Set.of(expectedGuava), false)
            + " selectedGuava=" + boundedValues(selection.selections().get("guava"), false)
            + " failureaccessState=" + classification(selection.selections().get("failureaccess"), expectedFailure)
            + " expectedFailureaccess=" + boundedValues(expectedFailure == null ? Set.of() : Set.of(expectedFailure), false)
            + " selectedFailureaccess=" + boundedValues(selection.selections().get("failureaccess"), false)
            + " resolvedCoordinates=" + boundedValues(selection.resolved(), true)
            + " omittedCoordinates=" + boundedValues(selection.omitted(), true);
    }

    private static void checkTree(Path path, String guava, String failure, String module) throws Exception {
        var actual = readTree(path).selections();
        String expectedFailure = expectedFailure(module, failure);
        boolean companionMatches = expectedFailure == null ? !actual.containsKey("failureaccess")
            : Set.of(expectedFailure).equals(actual.get("failureaccess"));
        if (!Set.of("jar:" + guava + ":compile").equals(actual.get("guava")) || !companionMatches)
            throw new IllegalStateException("resolved_tree_dependency_mismatch: " + treeSummary(path, guava, failure, module));
    }

    private void inspectResolution(String phase, String guava, String failure) throws Exception {
        for (String module : List.of("runtime", "deployment")) {
            Path pom = proof.resolve(phase + "-" + module + "-effective-pom.xml");
            maven(phase + "-" + module + "-effective-pom", "-pl", "quarkus/" + module,
                "help:effective-pom", "-Doutput=" + pom);
            checkEffectivePom(pom, guava, failure);
            evidence.setProperty(phase + "." + module + ".effectivePomSha256", hash(pom));
        }
        String filename = "target/accesslobby-" + phase + "-dependencies.txt";
        maven(phase + "-dependency-trees", "-pl", "quarkus/runtime,quarkus/deployment", "-am",
            "dependency:tree", "-Dverbose", "-DoutputType=text", "-DoutputFile=" + filename,
            "-Dincludes=com.google.guava:guava,com.google.guava:failureaccess,org.jspecify:jspecify,com.google.errorprone:error_prone_annotations,com.google.j2objc:j2objc-annotations");
        for (String module : List.of("runtime", "deployment")) {
            Path tree = source.resolve("quarkus/" + module + "/" + filename);
            Path output = proof.resolve(phase + "-" + module + "-dependencies.txt");
            Files.copy(tree, output);
            evidence.setProperty(phase + "." + module + ".dependencyTreeSha256", hash(output));
        }
        save(phase + "_dependency_trees_captured");
        // Print both bounded selections before either refusal; failed Docker RUNs
        // do not export their proof files, so stdout must identify the real graph.
        for (String module : List.of("runtime", "deployment"))
            System.out.println("AccessLobby dependency-tree diagnostic: "
                + treeSummary(proof.resolve(phase + "-" + module + "-dependencies.txt"), guava, failure, module));
        for (String module : List.of("runtime", "deployment"))
            checkTree(proof.resolve(phase + "-" + module + "-dependencies.txt"), guava, failure, module);
        save(phase + "_resolution_verified");
    }

    private void patch() throws Exception {
        Path pom = source.resolve("pom.xml");
        requireHash(pom, p("pom.baseline.sha256"));
        Path block = inputs.resolve("dependency-management.xml");
        requireHash(block, p("dependency.block.sha256"));
        String original = Files.readString(pom);
        String anchor = "    <dependencyManagement>\n\n        <dependencies>\n";
        if (original.indexOf(anchor) < 0 || original.indexOf(anchor) != original.lastIndexOf(anchor))
            throw new IllegalStateException("dependency_management_anchor_changed");
        Files.copy(pom, proof.resolve("upstream-root-pom.xml"));
        Files.writeString(pom, original.replace(anchor, anchor + Files.readString(block)));
        requireHash(pom, p("pom.patched.sha256"));
        evidence.setProperty("baselinePomSha256", p("pom.baseline.sha256"));
        evidence.setProperty("patchedPomSha256", hash(pom));
        requireHash(source.resolve("quarkus/runtime/pom.xml"), p("runtime.pom.sha256"));
        evidence.setProperty("upstreamRuntimePomSha256", p("runtime.pom.sha256"));
    }

    private void verifyDistribution(Path archive) throws Exception {
        var counts = new HashMap<String, Integer>();
        boolean license = false;
        try (var zip = new ZipFile(archive.toFile())) {
            var entries = zip.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                if (entry.isDirectory()) continue;
                if (entry.getName().endsWith("/LICENSE.txt"))
                    license |= hash(zip.getInputStream(entry).readAllBytes()).equals(p("license.sha256"));
                if (!entry.getName().endsWith(".jar")) continue;
                byte[] bytes = zip.getInputStream(entry).readAllBytes();
                try (var jar = new ZipInputStream(new ByteArrayInputStream(bytes))) {
                    for (ZipEntry nested; (nested = jar.getNextEntry()) != null;) {
                        if (nested.getName().equals("META-INF/maven/com.google.guava/failureaccess/pom.properties")
                            || nested.getName().equals("com/google/common/util/concurrent/internal/InternalFutureFailureAccess.class")
                            || nested.getName().equals("com/google/common/util/concurrent/internal/InternalFutures.class"))
                            throw new IllegalStateException("test_only_dependency_packaged: failureaccess");
                        for (String artifact : List.of("guava")) {
                            if (!nested.getName().equals("META-INF/maven/com.google.guava/" + artifact + "/pom.properties")) continue;
                            var properties = new Properties(); properties.load(jar);
                            if (!properties.getProperty("version", "").equals(p(artifact + ".version")) || !hash(bytes).equals(p(artifact + ".sha256")))
                                throw new IllegalStateException("packaged_dependency_mismatch: " + artifact);
                            counts.merge(artifact, 1, Integer::sum);
                        }
                    }
                }
            }
        }
        if (!license || !Integer.valueOf(1).equals(counts.get("guava")))
            throw new IllegalStateException("exact_packaged_dependencies_and_license_required");
        evidence.setProperty("distributionSha256", hash(archive));
        evidence.setProperty("guavaSha256", p("guava.sha256"));
        evidence.setProperty("packagedFailureaccessCount", "0");
    }

    void build() throws Exception {
        prepare();
        // The unmodified dependency model and real trees must pass before mutation.
        inspectResolution("baseline", "33.6.0-jre", "1.0.1");
        patch();
        inspectResolution("patched", "33.7.2-jre", "1.0.3");
        maven("server-build-tests-enabled", "-pl", "quarkus/deployment,quarkus/dist", "-am", "clean", "install");
        // This artifact is a managed deployment TEST input, never a runtime JAR.
        Path testDependency = work.resolve("maven-repository/com/google/guava/failureaccess/" + p("failureaccess.version")
            + "/failureaccess-" + p("failureaccess.version") + ".jar");
        requireHash(testDependency, p("failureaccess.sha256"));
        evidence.setProperty("managedTestFailureaccessSha256", hash(testDependency));
        evidence.setProperty("managedTestFailureaccessScope", "test@quarkus/deployment");
        Path archive = source.resolve("quarkus/dist/target/keycloak-26.8.2.zip");
        verifyDistribution(archive);
        Path out = Path.of(p("output.directory"));
        Files.createDirectories(out);
        unzip(archive, out);
        Files.move(out.resolve("keycloak-26.8.2"), out.resolve("keycloak"));
        try (var scripts = Files.newDirectoryStream(out.resolve("keycloak/bin"), "*.sh")) {
            for (Path script : scripts) Files.setPosixFilePermissions(script, PosixFilePermissions.fromString("rwxr-xr-x"));
        }
        save("distribution_built_and_packaged_dependencies_verified_runtime_unaccepted");
        Files.createDirectories(out.resolve("source-build-proof"));
        try (var files = Files.list(proof)) {
            for (Path file : files.toList()) Files.copy(file, out.resolve("source-build-proof").resolve(file.getFileName()));
        }
    }

    public static void main(String[] args) throws Exception {
        if (args.length != 2) throw new IllegalArgumentException("usage: BuildSource.java INPUTS.properties WORK_DIRECTORY");
        BuildSource build = new BuildSource(Path.of(args[0]), Path.of(args[1]));
        try { build.build(); }
        catch (Exception error) {
            build.evidence.setProperty("failureClass", error.getClass().getSimpleName());
            build.save(build.evidence.getProperty("phase", "initialization") + "_blocked");
            throw error;
        }
    }
}
