import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.PrintStream;
import java.io.PrintWriter;
import java.nio.charset.Charset;
import java.nio.file.Files;
import java.nio.file.Path;
import org.keycloak.client.admin.cli.commands.KcAdmCmd;
import org.keycloak.client.cli.common.Globals;
import org.keycloak.client.cli.util.ClassLoaderUtil;
import org.keycloak.client.cli.util.HttpUtil;
import org.keycloak.common.crypto.CryptoIntegration;

/**
 * Runs Keycloak's own admin commands (kcadm) one after another in one Java process, for
 * infra/keycloak/reconcile-realm.sh. kcadm itself starts Java for every command.
 *
 * <p>A request on standard input is the number of arguments and then each argument, all ended
 * by a zero byte. The command's output goes to the files "out" and "err" in the given private
 * folder, and its exit status, on a line of its own, to standard output. End of input ends it.
 */
public final class AdminSession {
    public static void main(String[] arguments) throws Exception {
        Path folder = Path.of(arguments[0]);
        PrintStream answers = System.out;
        PrintStream log = System.err;
        Charset output = System.out.charset();
        Charset errors = System.err.charset();
        Charset text = Charset.forName(System.getProperty("sun.jnu.encoding"));
        InputStream requests = new BufferedInputStream(System.in);

        // The same preparation as kcadm's own start (Globals.main), which ends Java after one command.
        ClassLoader loader = ClassLoaderUtil.resolveClassLoader(System.getProperty("kc.lib.dir"));
        Thread.currentThread().setContextClassLoader(loader);
        CryptoIntegration.init(loader);

        for (String count = next(requests, text); count != null; count = next(requests, text)) {
            String[] command = new String[Integer.parseInt(count)];
            for (int i = 0; i < command.length; i++) {
                command[i] = next(requests, text);
                if (command[i] == null) throw new EOFException("incomplete request");
            }
            // Collected first: some commands close their output themselves.
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            ByteArrayOutputStream err = new ByteArrayOutputStream();
            System.setOut(new PrintStream(out, true, output));
            System.setErr(new PrintStream(err, true, errors));
            int status = Globals.createCommandLine(new KcAdmCmd(), "kcadm.sh", new PrintWriter(System.err, true)).execute(command);
            System.out.flush();
            System.setErr(log);
            Files.write(folder.resolve("out"), out.toByteArray());
            Files.write(folder.resolve("err"), err.toByteArray());
            // A command may leave its connection unread. A new client per command, as with kcadm,
            // so that the next one never waits for it.
            HttpUtil.clearHttpClient();
            answers.println(status);
            answers.flush();
        }
    }

    private static String next(InputStream requests, Charset text) throws IOException {
        ByteArrayOutputStream value = new ByteArrayOutputStream();
        int read;
        while ((read = requests.read()) > 0) value.write(read);
        return read < 0 ? null : value.toString(text);
    }
}
