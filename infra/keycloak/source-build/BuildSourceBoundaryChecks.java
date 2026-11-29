import java.io.*;
import java.lang.reflect.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.zip.*;

/** Helper fixtures only; these do not claim a real Maven build or IAM acceptance. */
public final class BuildSourceBoundaryChecks {
    private static int passed;

    private static Object invoke(String method, Class<?>[] types, Object... arguments) throws Exception {
        Method target = BuildSource.class.getDeclaredMethod(method, types);
        target.setAccessible(true);
        try { return target.invoke(null, arguments); }
        catch (InvocationTargetException error) {
            if (error.getCause() instanceof Exception cause) throw cause;
            throw error;
        }
    }

    private static void refuses(String message, RunnableCheck check) throws Exception {
        try { check.run(); }
        catch (Exception expected) { passed++; return; }
        throw new AssertionError(message);
    }

    @FunctionalInterface private interface RunnableCheck { void run() throws Exception; }

    private static String digest(byte[] bytes) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    private static byte[] fixtureJar(String artifact, String version, String className) throws Exception {
        var output = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(output)) {
            if (artifact != null) {
                zip.putNextEntry(new ZipEntry("META-INF/maven/com.google.guava/" + artifact + "/pom.properties"));
                zip.write(("version=" + version + "\n").getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
            if (className != null) {
                zip.putNextEntry(new ZipEntry(className));
                zip.write("class fixture".getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
        }
        return output.toByteArray();
    }

    private static Path fixtureDistribution(Path directory, String name, Map<String, byte[]> jars) throws Exception {
        Path archive = directory.resolve(name + ".zip");
        try (var zip = new ZipOutputStream(Files.newOutputStream(archive))) {
            zip.putNextEntry(new ZipEntry("keycloak/LICENSE.txt"));
            zip.write("license fixture".getBytes(StandardCharsets.UTF_8));
            zip.closeEntry();
            for (var item : jars.entrySet()) {
                zip.putNextEntry(new ZipEntry(item.getKey()));
                zip.write(item.getValue());
                zip.closeEntry();
            }
        }
        return archive;
    }

    private static void verifyPackage(BuildSource build, Path archive) throws Exception {
        Method target = BuildSource.class.getDeclaredMethod("verifyDistribution", Path.class);
        target.setAccessible(true);
        try { target.invoke(build, archive); }
        catch (InvocationTargetException error) {
            if (error.getCause() instanceof Exception cause) throw cause;
            throw error;
        }
    }

    public static void main(String[] args) throws Exception {
        Path directory = Files.createTempDirectory("accesslobby-source-helper-");
        String effective = """
            <project xmlns="http://maven.apache.org/POM/4.0.0"><dependencyManagement><dependencies>
            <dependency><groupId>com.google.guava</groupId><artifactId>guava</artifactId><version>33.7.2-jre</version></dependency>
            <dependency><groupId>com.google.guava</groupId><artifactId>failureaccess</artifactId><version>1.0.3</version></dependency>
            </dependencies></dependencyManagement></project>
            """;
        Path pom = directory.resolve("effective.xml");
        Files.writeString(pom, effective);
        Class<?>[] modelTypes = {Path.class, String.class, String.class};
        Class<?>[] treeTypes = {Path.class, String.class, String.class, String.class};
        invoke("checkEffectivePom", modelTypes, pom, "33.7.2-jre", "1.0.3"); passed++;
        refuses("old effective Guava accepted", () -> invoke("checkEffectivePom", modelTypes, pom, "33.6.0-jre", "1.0.3"));
        Files.writeString(pom, "<!DOCTYPE project [<!ENTITY external SYSTEM 'file:///not-a-real-secret'>]>" + effective);
        refuses("external document type accepted", () -> invoke("checkEffectivePom", modelTypes, pom, "33.7.2-jre", "1.0.3"));

        Path tree = directory.resolve("dependencies.txt");
        String[][] phases = {{"33.6.0-jre", "1.0.1"}, {"33.7.2-jre", "1.0.3"}};
        for (String[] phase : phases) {
            String guava = phase[0], helper = phase[1];
            String runtime = "+- com.google.guava:guava:jar:" + guava + ":compile\n";
            String test = "+- com.google.guava:failureaccess:jar:" + helper + ":test\n";
            Files.writeString(tree, runtime);
            invoke("checkTree", treeTypes, tree, guava, helper, "runtime"); passed++;
            String summary = (String) invoke("treeSummary", treeTypes, tree, guava, helper, "runtime");
            if (!summary.contains("graphRole=runtime") || !summary.contains("failureaccessState=expected-absent")
                || !summary.contains("selectedFailureaccess=[absent]") || !summary.matches(".*treeSha256=[a-f0-9]{64} .*"))
                throw new AssertionError("runtime absence diagnostic is not explicit");
            passed++;
            Files.writeString(tree, runtime + test);
            invoke("checkTree", treeTypes, tree, guava, helper, "deployment"); passed++;
            refuses("runtime test-helper leakage accepted", () -> invoke("checkTree", treeTypes, tree, guava, helper, "runtime"));
            Files.writeString(tree, runtime);
            refuses("missing deployment test-helper accepted", () -> invoke("checkTree", treeTypes, tree, guava, helper, "deployment"));
            for (String scope : List.of("compile", "runtime", "provided")) {
                Files.writeString(tree, runtime + test.replace(":test", ":" + scope));
                refuses("wrong deployment helper scope accepted", () -> invoke("checkTree", treeTypes, tree, guava, helper, "deployment"));
            }
            for (String scope : List.of("test", "runtime", "provided")) {
                Files.writeString(tree, runtime.replace(":compile", ":" + scope));
                refuses("wrong Guava scope accepted", () -> invoke("checkTree", treeTypes, tree, guava, helper, "runtime"));
            }
            Files.writeString(tree, runtime + test.replace(helper, "0.0.0"));
            refuses("wrong test-helper version accepted", () -> invoke("checkTree", treeTypes, tree, guava, helper, "deployment"));
            Files.writeString(tree, runtime.replace(guava, "0.0.0"));
            refuses("wrong Guava version accepted", () -> invoke("checkTree", treeTypes, tree, guava, helper, "runtime"));
            Files.writeString(tree, test);
            refuses("missing Guava accepted", () -> invoke("checkTree", treeTypes, tree, guava, helper, "deployment"));
            Files.writeString(tree, runtime.replace(":jar:", ":bundle:"));
            refuses("unknown artifact type accepted", () -> invoke("checkTree", treeTypes, tree, guava, helper, "runtime"));
        }
        Files.writeString(tree, "+- com.google.guava:guava:jar:33.7.2-jre:compile\n");
        refuses("unknown graph role accepted", () -> invoke("checkTree", treeTypes, tree, "33.7.2-jre", "1.0.3", "other"));
        String validRuntime = "+- com.google.guava:guava:jar:33.7.2-jre:compile\n";
        for (String malformed : List.of(
            "com.google.guava:failureaccess", "com.google.guava:failureaccess:",
            "com.google.guava:guava", "com.google.guava:guava:")) {
            Files.writeString(tree, validRuntime + "+- " + malformed + "\n");
            refuses("malformed guarded coordinate accepted",
                () -> invoke("checkTree", treeTypes, tree, "33.7.2-jre", "1.0.3", "runtime"));
        }
        for (String neighbor : List.of(
            "com.google.guava:failureaccess-extra:jar:1.0.3:compile",
            "com.google.guava:guava-extra:jar:33.7.2-jre:compile",
            "com.google.guava.extra:failureaccess:jar:1.0.3:compile",
            "other.com.google.guava:failureaccess:jar:1.0.3:compile")) {
            Files.writeString(tree, validRuntime + "+- " + neighbor + "\n");
            invoke("checkTree", treeTypes, tree, "33.7.2-jre", "1.0.3", "runtime"); passed++;
        }
        Files.writeString(tree, validRuntime
            + "(com.google.guava:failureaccess:jar:1.0.3:test - omitted for duplicate)\n");
        invoke("checkTree", treeTypes, tree, "33.7.2-jre", "1.0.3", "runtime"); passed++;

        StringBuilder many = new StringBuilder("private-context-do-not-print\n");
        for (int i = 0; i < 100; i++) many.append("+- com.google.guava:guava:jar:unselected-").append(i).append(":compile\n");
        many.append("+- com.google.guava:guava:jar:invalid?private-value:compile\n");
        Files.writeString(tree, many);
        refuses("unexpected graph accepted", () -> invoke("checkTree", treeTypes, tree, "33.7.2-jre", "1.0.3", "runtime"));
        String bounded = (String) invoke("treeSummary", treeTypes, tree, "33.7.2-jre", "1.0.3", "runtime");
        if (bounded.length() > 4096 || !bounded.contains("truncated:") || !bounded.contains("guavaState=unexpected")
            || bounded.contains("private-context-do-not-print") || bounded.contains("invalid?private-value"))
            throw new AssertionError("selection diagnostic is unbounded or exposes raw context");
        passed++;

        byte[] good = fixtureJar("guava", "33.7.2-jre", null);
        Properties packagePins = new Properties();
        packagePins.setProperty("source.commit", "fixture");
        packagePins.setProperty("derivative.version", "fixture");
        packagePins.setProperty("guava.version", "33.7.2-jre");
        packagePins.setProperty("guava.sha256", digest(good));
        packagePins.setProperty("license.sha256", digest("license fixture".getBytes(StandardCharsets.UTF_8)));
        Path packageProperties = directory.resolve("fixture.properties");
        try (var output = Files.newOutputStream(packageProperties)) { packagePins.store(output, "fixture only"); }
        BuildSource build = new BuildSource(packageProperties, directory.resolve("package-work"));
        String runtimeJar = "keycloak/lib/lib/main/guava.jar";
        verifyPackage(build, fixtureDistribution(directory, "valid-no-helper", Map.of(runtimeJar, good))); passed++;
        refuses("missing packaged Guava accepted", () -> verifyPackage(build, fixtureDistribution(directory, "no-guava", Map.of())));
        refuses("wrong packaged Guava accepted", () -> verifyPackage(build, fixtureDistribution(directory, "old-guava",
            Map.of(runtimeJar, fixtureJar("guava", "33.6.0-jre", null)))));
        refuses("duplicate packaged Guava accepted", () -> verifyPackage(build, fixtureDistribution(directory, "duplicate-guava",
            Map.of(runtimeJar, good, "keycloak/providers/other-guava.jar", good))));
        for (String version : List.of("1.0.1", "1.0.3")) {
            Path leaking = fixtureDistribution(directory, "helper-" + version,
                Map.of(runtimeJar, good, "keycloak/providers/renamed.jar", fixtureJar("failureaccess", version, null)));
            refuses("test-only helper metadata packaged", () -> verifyPackage(build, leaking));
        }
        int classIndex = 0;
        for (String className : List.of(
            "com/google/common/util/concurrent/internal/InternalFutureFailureAccess.class",
            "com/google/common/util/concurrent/internal/InternalFutures.class")) {
            Path leaking = fixtureDistribution(directory, "helper-class-" + classIndex++,
                Map.of(runtimeJar, good, "keycloak/providers/renamed.jar", fixtureJar(null, null, className)));
            refuses("test-only helper class packaged", () -> verifyPackage(build, leaking));
        }
        Path archive = directory.resolve("unsafe.zip");
        try (var zip = new ZipOutputStream(Files.newOutputStream(archive))) {
            zip.putNextEntry(new ZipEntry("../escaped")); zip.write(1); zip.closeEntry();
        }
        refuses("archive escaped output root", () -> invoke("unzip", new Class<?>[]{Path.class, Path.class}, archive, directory.resolve("output")));
        if (Files.exists(directory.resolve("escaped"))) throw new AssertionError("archive traversal wrote outside root");
        System.out.println("BuildSource boundary checks: " + passed + " passed; real build acceptance remains separate.");
    }
}
