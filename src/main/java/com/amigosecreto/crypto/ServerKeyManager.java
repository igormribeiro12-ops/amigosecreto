package com.amigosecreto.crypto;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import javax.crypto.Cipher;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import java.util.List;

/**
 * Par de chaves RSA-3072 do servidor, usado para cifrar no banco os nomes da sala e dos participantes.
 * <p>
 * Na primeira execução o par é gerado e gravado em {@code amigo.key-file}. A chave privada nunca vai
 * para o disco em claro: é cifrada com AES-256-GCM, com chave derivada da senha
 * {@code amigo.key-password} via PBKDF2-HMAC-SHA256.
 */
@Component
public class ServerKeyManager {

    private static final Logger log = LoggerFactory.getLogger(ServerKeyManager.class);
    private static final String DEV_PASSWORD = "somente-para-desenvolvimento";
    private static final int PBKDF2_ITERATIONS = 310_000;

    private final PublicKey publicKey;
    private final PrivateKey privateKey;

    public ServerKeyManager(@Value("${amigo.key-file}") String keyFile,
                            @Value("${amigo.key-password:}") String password) throws IOException {
        if (password == null || password.isBlank()) {
            log.warn("AMIGO_KEY_PASSWORD não definida: usando senha de desenvolvimento. "
                    + "NÃO use assim em produção.");
            password = DEV_PASSWORD;
        }
        Path path = Path.of(keyFile);
        KeyPair pair = Files.exists(path) ? load(path, password) : generateAndStore(path, password);
        this.publicKey = pair.getPublic();
        this.privateKey = pair.getPrivate();
    }

    public String encrypt(String plaintext, String context) {
        return HybridCrypto.encrypt(publicKey, plaintext, context);
    }

    public String decrypt(String payload, String context) {
        return HybridCrypto.decrypt(privateKey, payload, context);
    }

    private static KeyPair generateAndStore(Path path, String password) throws IOException {
        try {
            KeyPairGenerator gen = KeyPairGenerator.getInstance("RSA");
            gen.initialize(3072, new SecureRandom());
            KeyPair pair = gen.generateKeyPair();

            byte[] salt = new byte[16];
            byte[] iv = new byte[12];
            SecureRandom rng = new SecureRandom();
            rng.nextBytes(salt);
            rng.nextBytes(iv);
            Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
            aes.init(Cipher.ENCRYPT_MODE, deriveKey(password, salt), new GCMParameterSpec(128, iv));
            byte[] encryptedPrivate = aes.doFinal(pair.getPrivate().getEncoded());

            Base64.Encoder b64 = Base64.getEncoder();
            String content = String.join("\n", "v1",
                    b64.encodeToString(salt),
                    b64.encodeToString(iv),
                    b64.encodeToString(encryptedPrivate),
                    b64.encodeToString(pair.getPublic().getEncoded())) + "\n";

            if (path.getParent() != null) {
                Files.createDirectories(path.getParent());
            }
            Files.writeString(path, content, StandardCharsets.US_ASCII);
            try {
                Files.setPosixFilePermissions(path, PosixFilePermissions.fromString("rw-------"));
            } catch (UnsupportedOperationException ignored) {
                // sistema de arquivos sem permissões POSIX (Windows)
            }
            log.info("Novo par de chaves RSA do servidor gerado em {}", path.toAbsolutePath());
            return pair;
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Não foi possível gerar as chaves do servidor", e);
        }
    }

    private static KeyPair load(Path path, String password) throws IOException {
        List<String> lines = Files.readAllLines(path, StandardCharsets.US_ASCII);
        if (lines.size() < 5 || !"v1".equals(lines.get(0))) {
            throw new IllegalStateException("Arquivo de chave inválido: " + path);
        }
        Base64.Decoder b64 = Base64.getDecoder();
        try {
            Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
            aes.init(Cipher.DECRYPT_MODE, deriveKey(password, b64.decode(lines.get(1))),
                    new GCMParameterSpec(128, b64.decode(lines.get(2))));
            byte[] pkcs8 = aes.doFinal(b64.decode(lines.get(3)));
            KeyFactory kf = KeyFactory.getInstance("RSA");
            PrivateKey priv = kf.generatePrivate(new PKCS8EncodedKeySpec(pkcs8));
            PublicKey pub = kf.generatePublic(new X509EncodedKeySpec(b64.decode(lines.get(4))));
            return new KeyPair(pub, priv);
        } catch (javax.crypto.AEADBadTagException e) {
            throw new IllegalStateException("Senha da chave do servidor incorreta (AMIGO_KEY_PASSWORD)", e);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Não foi possível ler a chave do servidor", e);
        }
    }

    private static SecretKeySpec deriveKey(String password, byte[] salt) throws GeneralSecurityException {
        PBEKeySpec spec = new PBEKeySpec(password.toCharArray(), salt, PBKDF2_ITERATIONS, 256);
        try {
            byte[] key = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
            return new SecretKeySpec(key, "AES");
        } finally {
            spec.clearPassword();
        }
    }
}
