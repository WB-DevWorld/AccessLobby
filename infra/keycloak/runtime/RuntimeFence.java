import java.io.InputStream;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;

/** A local component check; it never claims to inspect the running Keycloak JVM. */
public final class RuntimeFence {
    private static final String EXPECTED_RUNTIME = "21.0.13.1+2-LTS";
    private static final String EXPECTED_CA_SHA256 = "868c92b50f99bcb97b1b84b87850a69623264972b3e18e868646a894535980a5";
    private static final String EMSIGN_G3_SHA256 = "86a1ecba089c4a8d3bbe2734c612ba341d813e043cf9e8a862cd5c57a36bbe6b";

    private static void require(boolean condition) {
        if (!condition) throw new IllegalStateException("runtime_fence_failed");
    }

    public static void main(String[] args) {
        try {
            require(args.length == 0);
            require(System.getProperty("java.runtime.version").equals(EXPECTED_RUNTIME));
            require(System.getProperty("java.vendor").equals("Eclipse Adoptium"));
            require(Charset.defaultCharset().equals(StandardCharsets.UTF_8));
            // Test the pinned default bundle; an override needs its own explicit qualification.
            require(System.getProperty("javax.net.ssl.trustStore") == null);
            Path cacerts = Path.of(System.getProperty("java.home"), "lib", "security", "cacerts");
            require(!Files.isSymbolicLink(cacerts));
            String storeHash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(cacerts)));
            require(storeHash.equals(EXPECTED_CA_SHA256));
            KeyStore store = KeyStore.getInstance("JKS");
            try (InputStream input = Files.newInputStream(cacerts)) {
                // Public trust-anchor store integrity password; this store contains no private key.
                store.load(input, "changeit".toCharArray());
            }
            TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
            factory.init(store);
            X509TrustManager manager = (X509TrustManager) Arrays.stream(factory.getTrustManagers())
                    .filter(value -> value instanceof X509TrustManager).findFirst().orElseThrow();
            X509Certificate[] roots = manager.getAcceptedIssuers();
            require(roots.length > 50);
            for (X509Certificate root : roots) {
                String fingerprint = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(root.getEncoded()));
                require(!fingerprint.equals(EMSIGN_G3_SHA256));
                require(!root.getSubjectX500Principal().getName().contains("CN=AAA Certificate Services"));
            }
            SecureRandom random = new SecureRandom();
            byte[] plain = "AccessLobby runtime component fixture".getBytes(StandardCharsets.UTF_8);
            KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
            generator.initialize(2048, random);
            KeyPair pair = generator.generateKeyPair();
            Signature signature = Signature.getInstance("SHA256withRSA");
            signature.initSign(pair.getPrivate(), random);
            signature.update(plain);
            byte[] signed = signature.sign();
            signature.initVerify(pair.getPublic());
            signature.update(plain);
            require(signature.verify(signed));
            KeyGenerator aes = KeyGenerator.getInstance("AES");
            aes.init(256, random);
            var key = aes.generateKey();
            byte[] nonce = new byte[12];
            random.nextBytes(nonce);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, nonce));
            byte[] encrypted = cipher.doFinal(plain);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, nonce));
            require(Arrays.equals(plain, cipher.doFinal(encrypted)));
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(new byte[32], "HmacSHA256"));
            require(mac.doFinal(plain).length == 32);
            SSLContext tls = SSLContext.getInstance("TLS");
            tls.init(null, factory.getTrustManagers(), random);
            List<String> protocols = Arrays.asList(tls.getSupportedSSLParameters().getProtocols());
            require(protocols.contains("TLSv1.3") && protocols.contains("TLSv1.2"));
            System.out.println("{\"contract\":\"accesslobby.owned-jre-core.v1\",\"passed\":true,"
                    + "\"runtime\":\"" + EXPECTED_RUNTIME + "\",\"vendor\":\"Eclipse Adoptium\","
                    + "\"charset\":\"UTF-8\",\"defaultCaSha256\":\"" + storeHash + "\","
                    + "\"defaultCaCount\":" + roots.length + ",\"distrustedRootsAbsent\":true,"
                    + "\"rsaAesHmacRoundTrip\":true,\"tls12And13Available\":true,"
                    + "\"scope\":\"separate local component JVM; no server TLS, SMTP or running Keycloak acceptance\"}");
        } catch (Exception error) {
            // Exception messages and VM environment values can contain private configuration.
            System.err.println("runtime_fence_failed");
            System.exit(1);
        }
    }
}
