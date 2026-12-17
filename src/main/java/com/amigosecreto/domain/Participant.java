package com.amigosecreto.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;

import java.time.Instant;

/**
 * Participante de uma sala.
 * <ul>
 *   <li>{@code nameEnc}: nome cifrado com a chave pública do SERVIDOR.</li>
 *   <li>{@code publicKey}: chave pública RSA gerada no navegador do participante
 *       (a privada nunca sai do aparelho dele).</li>
 *   <li>{@code resultEnc}: quem ele tirou, cifrado com a chave pública DELE. Nem o servidor
 *       nem o administrador conseguem ler.</li>
 * </ul>
 */
@Entity
@Table(name = "participants")
public class Participant {

    @Id
    @Column(length = 32)
    private String id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "room_id", nullable = false)
    private Room room;

    @Column(name = "name_enc", nullable = false, length = 2048)
    private String nameEnc;

    @Column(name = "public_key", nullable = false, length = 1024)
    private String publicKey;

    @Column(name = "token_hash", nullable = false, length = 64)
    private String tokenHash;

    @Column(name = "result_enc", length = 2048)
    private String resultEnc;

    @Column(nullable = false)
    private boolean admin;

    @Column(name = "joined_at", nullable = false)
    private Instant joinedAt = Instant.now();

    protected Participant() {}

    public Participant(String id, Room room, String publicKey, String tokenHash, boolean admin) {
        this.id = id;
        this.room = room;
        this.publicKey = publicKey;
        this.tokenHash = tokenHash;
        this.admin = admin;
    }

    public String getId() { return id; }
    public Room getRoom() { return room; }
    public String getNameEnc() { return nameEnc; }
    public void setNameEnc(String nameEnc) { this.nameEnc = nameEnc; }
    public String getPublicKey() { return publicKey; }
    public String getTokenHash() { return tokenHash; }
    public String getResultEnc() { return resultEnc; }
    public void setResultEnc(String resultEnc) { this.resultEnc = resultEnc; }
    public boolean isAdmin() { return admin; }
    public Instant getJoinedAt() { return joinedAt; }
}
