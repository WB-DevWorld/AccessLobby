import java.lang.reflect.*;
import java.nio.file.*;
import java.util.zip.*;

/** Local helper checks only; these do not claim a real Maven build or IAM acceptance. */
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
        Class<?>[] resolutionTypes = {Path.class, String.class, String.class};
        invoke("checkEffectivePom", resolutionTypes, pom, "33.7.2-jre", "1.0.3"); passed++;
        refuses("old effective Guava accepted", () -> invoke("checkEffectivePom", resolutionTypes, pom, "33.6.0-jre", "1.0.3"));
        Files.writeString(pom, "<!DOCTYPE project [<!ENTITY external SYSTEM 'file:///not-a-real-secret'>]>" + effective);
        refuses("external document type accepted", () -> invoke("checkEffectivePom", resolutionTypes, pom, "33.7.2-jre", "1.0.3"));
        Path tree = directory.resolve("dependencies.txt");
        String resolved = "+- com.google.guava:guava:jar:33.7.2-jre:compile\n+- com.google.guava:failureaccess:jar:1.0.3:compile\n";
        Files.writeString(tree, resolved + "(com.google.guava:guava:jar:33.6.0-jre:compile - omitted for conflict with 33.7.2-jre)\n");
        invoke("checkTree", resolutionTypes, tree, "33.7.2-jre", "1.0.3"); passed++;
        Files.writeString(tree, resolved + "+- com.google.guava:guava:jar:33.6.0-jre:compile\n");
        refuses("mixed resolved Guava accepted", () -> invoke("checkTree", resolutionTypes, tree, "33.7.2-jre", "1.0.3"));
        Files.writeString(tree, "+- com.google.guava:guava:jar:33.7.2-jre:compile\n");
        refuses("missing runtime companion accepted", () -> invoke("checkTree", resolutionTypes, tree, "33.7.2-jre", "1.0.3"));
        String missing = (String) invoke("treeSummary", resolutionTypes, tree, "33.7.2-jre", "1.0.3");
        if (!missing.contains("guavaState=expected") || !missing.contains("failureaccessState=missing")
            || !missing.contains("selectedFailureaccess=[absent]")
            || !missing.contains("com.google.guava:guava:jar:33.7.2-jre:compile")
            || !missing.matches(".*treeSha256=[a-f0-9]{64} .*"))
            throw new AssertionError("missing selection diagnostic is not exact");
        passed++;
        Files.writeString(tree, "+- com.google.guava:guava:bundle:33.7.2-jre:compile\n");
        refuses("unknown artifact type accepted", () -> invoke("checkTree", resolutionTypes, tree, "33.7.2-jre", "1.0.3"));
        String unknown = (String) invoke("treeSummary", resolutionTypes, tree, "33.7.2-jre", "1.0.3");
        if (!unknown.contains("guavaState=missing") || !unknown.contains("com.google.guava:guava:bundle:33.7.2-jre:compile"))
            throw new AssertionError("unknown artifact format diagnostic is missing");
        passed++;
        StringBuilder many = new StringBuilder("private-context-do-not-print\n");
        for (int i = 0; i < 100; i++) many.append("+- com.google.guava:guava:jar:unselected-").append(i).append(":compile\n");
        many.append("+- com.google.guava:guava:jar:invalid?private-value:compile\n");
        Files.writeString(tree, many);
        refuses("unexpected graph accepted", () -> invoke("checkTree", resolutionTypes, tree, "33.7.2-jre", "1.0.3"));
        String bounded = (String) invoke("treeSummary", resolutionTypes, tree, "33.7.2-jre", "1.0.3");
        if (bounded.length() > 4096 || !bounded.contains("truncated:") || !bounded.contains("guavaState=unexpected")
            || bounded.contains("private-context-do-not-print") || bounded.contains("invalid?private-value"))
            throw new AssertionError("selection diagnostic is unbounded or exposes raw context");
        passed++;
        Path archive = directory.resolve("unsafe.zip");
        try (var zip = new ZipOutputStream(Files.newOutputStream(archive))) {
            zip.putNextEntry(new ZipEntry("../escaped")); zip.write(1); zip.closeEntry();
        }
        refuses("archive escaped output root", () -> invoke("unzip", new Class<?>[]{Path.class, Path.class}, archive, directory.resolve("output")));
        if (Files.exists(directory.resolve("escaped"))) throw new AssertionError("archive traversal wrote outside root");
        System.out.println("BuildSource boundary checks: " + passed + " passed; real build acceptance remains separate.");
    }
}
