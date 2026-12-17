package com.amigosecreto.domain;

import jakarta.persistence.CascadeType;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.OneToMany;
import jakarta.persistence.OrderBy;
import jakarta.persistence.Table;
import jakarta.persistence.Version;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/** Uma sala de sorteio. O nome fica cifrado com a chave pública do servidor. */
@Entity
@Table(name = "rooms")
public class Room {

    public enum Status { OPEN, DRAWN }

    @Id
    @Column(length = 32)
    private String id;

    @Column(name = "name_enc", nullable = false, length = 2048)
    private String nameEnc;

    @Column(name = "admin_token_hash", nullable = false, length = 64)
    private String adminTokenHash;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 10)
    private Status status = Status.OPEN;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt = Instant.now();

    @Column(name = "drawn_at")
    private Instant drawnAt;

    /** Bloqueio otimista: impede dois sorteios simultâneos da mesma sala. */
    @Version
    private long version;

    @OneToMany(mappedBy = "room", cascade = CascadeType.ALL, orphanRemoval = true)
    @OrderBy("joinedAt ASC")
    private List<Participant> participants = new ArrayList<>();

    protected Room() {}

    public Room(String id) {
        this.id = id;
    }

    public String getId() { return id; }
    public String getNameEnc() { return nameEnc; }
    public void setNameEnc(String nameEnc) { this.nameEnc = nameEnc; }
    public String getAdminTokenHash() { return adminTokenHash; }
    public void setAdminTokenHash(String adminTokenHash) { this.adminTokenHash = adminTokenHash; }
    public Status getStatus() { return status; }
    public Instant getCreatedAt() { return createdAt; }
    public Instant getDrawnAt() { return drawnAt; }
    public List<Participant> getParticipants() { return participants; }

    public void markDrawn() {
        this.status = Status.DRAWN;
        this.drawnAt = Instant.now();
    }
}
