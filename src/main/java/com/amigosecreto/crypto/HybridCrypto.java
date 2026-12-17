package com.amigosecreto.crypto;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.MGF1ParameterSpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;

/**
 * Criptografia híbrida (padrão "envelope"):
 * <ol>
 *   <li>gera uma chave AES-256 aleatória e cifra o texto com AES-GCM;</li>
 *   <li>cifra essa chave AES com a chave PÚBLICA RSA do destinatário (RSA-OAEP / SHA-256).</li>
 * </ol>
 * Só quem tem a chave PRIVADA correspondente consegue abrir.
 * <p>
 * Formato: {@code v1.<chaveAES cifrada>.<iv>.<texto cifrado+tag>} (Base64 padrão).
 * É o mesmo formato que o navegador decifra com WebCrypto em {@code crypto.js}.
 * <p>
 * O parâmetro {@code context} vira o "additional authenticated data" do AES-GCM: amarra o
 * texto cifrado ao registro a que pertence, então copiar o valor de uma linha para outra
 * no banco faz a decifragem falhar.
 */
public final class HybridCrypto {

    private static final SecureRandom RNG = new SecureRandom();
    private static final String VERSION = "v1";
    private static final int MIN_RSA_BITS = 2048;

    // Precisa ser explícito: o padrão do Java usa MGF1 com SHA-1, o WebCrypto usa SHA-256.
    private static final OAEPParameterSpec OAEP_SHA256 = new OAEPParameterSpec(
            "SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT);

    private HybridCrypto() {}

    public static String encrypt(PublicKey recipient, String plaintext, String context) {
        try {
            KeyGenerator kg = KeyGenerator.getInstance("AES");
            kg.init(256, RNG);
            SecretKey aesKey = kg.generateKey();

            byte[] iv = new byte[12];
            RNG.nextBytes(iv);
            Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
            aes.init(Cipher.ENCRYPT_MODE, aesKey, new GCMParameterSpec(128, iv));
            aes.updateAAD(context.getBytes(StandardCharsets.UTF_8));
            byte[] ct = aes.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));

            Cipher rsa = Cipher.getInstance("RSA/ECB/OAEPPadding");
            rsa.init(Cipher.ENCRYPT_MODE, recipient, OAEP_SHA256, RNG);
            byte[] wrappedKey = rsa.doFinal(aesKey.getEncoded());

            Base64.Encoder b64 = Base64.getEncoder();
            return VERSION + "." + b64.encodeToString(wrappedKey) + "." + b64.encodeToString(iv) + "."
                    + b64.encodeToString(ct);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Falha ao criptografar", e);
        }
    }

    public static String decrypt(PrivateKey key, String payload, String context) {
        String[] parts = payload.split("\\.");
        if (parts.length != 4 || !VERSION.equals(parts[0])) {
            throw new IllegalArgumentException("Formato de dado cifrado inválido");
        }
        try {
            Base64.Decoder b64 = Base64.getDecoder();
            Cipher rsa = Cipher.getInstance("RSA/ECB/OAEPPadding");
            rsa.init(Cipher.DECRYPT_MODE, key, OAEP_SHA256);
            byte[] rawAes = rsa.doFinal(b64.decode(parts[1]));

            Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
            aes.init(Cipher.DECRYPT_MODE, new SecretKeySpec(rawAes, "AES"),
                    new GCMParameterSpec(128, b64.decode(parts[2])));
            aes.updateAAD(context.getBytes(StandardCharsets.UTF_8));
            return new String(aes.doFinal(b64.decode(parts[3])), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Falha ao descriptografar", e);
        }
    }

    /** Lê uma chave pública RSA enviada pelo navegador (SPKI em Base64). */
    public static PublicKey parsePublicKey(String spkiBase64) {
        PublicKey key;
        try {
            byte[] der = Base64.getDecoder().decode(spkiBase64);
            key = KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(der));
        } catch (IllegalArgumentException | GeneralSecurityException e) {
            throw new IllegalArgumentException("Chave pública inválida", e);
        }
        if (!(key instanceof RSAPublicKey rsa) || rsa.getModulus().bitLength() < MIN_RSA_BITS) {
            throw new IllegalArgumentException("Chave pública RSA inválida ou menor que " + MIN_RSA_BITS + " bits");
        }
        return key;
    }
}
