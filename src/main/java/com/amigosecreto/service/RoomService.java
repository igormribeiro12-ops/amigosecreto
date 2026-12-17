package com.amigosecreto.service;

import com.amigosecreto.crypto.HybridCrypto;
import com.amigosecreto.crypto.ServerKeyManager;
import com.amigosecreto.crypto.Tokens;
import com.amigosecreto.domain.Participant;
import com.amigosecreto.domain.Room;
import com.amigosecreto.domain.RoomRepository;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.security.SecureRandom;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

@Service
public class RoomService {

    public static final int MIN_PARTICIPANTS = 3;
    public static final int MAX_PARTICIPANTS = 100;
    private static final int MAX_NAME = 40;
    private static final int MAX_ROOM_NAME = 60;

    private final SecureRandom rng = new SecureRandom();
    private final RoomRepository rooms;
    private final ServerKeyManager serverKeys;

    public RoomService(RoomRepository rooms, ServerKeyManager serverKeys) {
        this.rooms = rooms;
        this.serverKeys = serverKeys;
    }

    // ---------- tipos de retorno ----------

    public record Credentials(String participantId, String participantToken) {}

    public record CreatedRoom(String roomId, String adminToken, Credentials participant) {}

    public record ParticipantView(String id, String name, boolean admin) {}

    public record RoomView(String id, String name, String status, int minParticipants,
                           int maxParticipants, List<ParticipantView> participants) {}

    public record MeView(String participantId, String name, boolean admin) {}

    // ---------- operações ----------

    @Transactional
    public CreatedRoom create(String roomName, String adminName, String publicKey) {
        String cleanRoomName = clean(roomName, MAX_ROOM_NAME, "Nome da sala");
        String cleanAdminName = clean(adminName, MAX_NAME, "Seu nome");
        HybridCrypto.parsePublicKey(publicKey);

        Room room = new Room(Tokens.newId());
        room.setNameEnc(serverKeys.encrypt(cleanRoomName, roomNameContext(room.getId())));
        String adminToken = Tokens.newSecret();
        room.setAdminTokenHash(Tokens.hash(adminToken));

        Credentials creds = addParticipant(room, cleanAdminName, publicKey, true);
        rooms.save(room);
        return new CreatedRoom(room.getId(), adminToken, creds);
    }

    @Transactional(readOnly = true)
    public RoomView view(String roomId) {
        Room room = find(roomId);
        List<ParticipantView> list = room.getParticipants().stream()
                .map(p -> new ParticipantView(p.getId(), nameOf(p), p.isAdmin()))
                .toList();
        return new RoomView(room.getId(), serverKeys.decrypt(room.getNameEnc(), roomNameContext(room.getId())),
                room.getStatus().name(), MIN_PARTICIPANTS, MAX_PARTICIPANTS, list);
    }

    @Transactional
    public Credentials join(String roomId, String name, String publicKey) {
        Room room = findForUpdate(roomId);
        if (room.getStatus() != Room.Status.OPEN) {
            throw ApiException.conflict("O sorteio desta sala já foi feito.");
        }
        if (room.getParticipants().size() >= MAX_PARTICIPANTS) {
            throw ApiException.conflict("A sala está cheia.");
        }
        String cleanName = clean(name, MAX_NAME, "Seu nome");
        HybridCrypto.parsePublicKey(publicKey);

        String key = comparable(cleanName);
        boolean taken = room.getParticipants().stream().anyMatch(p -> comparable(nameOf(p)).equals(key));
        if (taken) {
            throw ApiException.conflict("Já existe alguém com esse nome na sala. Use um sobrenome ou apelido.");
        }
        return addParticipant(room, cleanName, publicKey, false);
    }

    @Transactional(readOnly = true)
    public MeView me(String roomId, String participantId, String token) {
        Participant p = authenticate(find(roomId), participantId, token);
        return new MeView(p.getId(), nameOf(p), p.isAdmin());
    }

    @Transactional
    public void remove(String roomId, String adminToken, String participantId) {
        Room room = findForUpdate(roomId);
        requireAdmin(room, adminToken);
        if (room.getStatus() != Room.Status.OPEN) {
            throw ApiException.conflict("Não é possível remover participantes depois do sorteio.");
        }
        Participant target = room.getParticipants().stream()
                .filter(p -> p.getId().equals(participantId))
                .findFirst()
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Participante não encontrado."));
        if (target.isAdmin()) {
            throw ApiException.badRequest("O administrador não pode ser removido.");
        }
        room.getParticipants().remove(target);
    }

    /**
     * Faz o sorteio. Os participantes são embaralhados com {@link SecureRandom} e cada um tira o
     * próximo da lista (um único ciclo): ninguém tira a si mesmo e, com 3 ou mais pessoas, não há pares
     * que se tiraram mutuamente.
     * <p>
     * O resultado de cada um é cifrado com a chave pública DELE. Os pares sorteados só existem
     * em memória durante esta chamada; no banco fica apenas o texto cifrado.
     */
    @Transactional
    public void draw(String roomId, String adminToken) {
        Room room = findForUpdate(roomId);
        requireAdmin(room, adminToken);
        if (room.getStatus() != Room.Status.OPEN) {
            throw ApiException.conflict("O sorteio desta sala já foi feito.");
        }
        List<Participant> order = new ArrayList<>(room.getParticipants());
        if (order.size() < MIN_PARTICIPANTS) {
            throw ApiException.conflict("São necessárias pelo menos " + MIN_PARTICIPANTS + " pessoas para sortear.");
        }
        Collections.shuffle(order, rng);
        for (int i = 0; i < order.size(); i++) {
            Participant giver = order.get(i);
            Participant receiver = order.get((i + 1) % order.size());
            giver.setResultEnc(HybridCrypto.encrypt(
                    HybridCrypto.parsePublicKey(giver.getPublicKey()),
                    nameOf(receiver),
                    resultContext(room.getId(), giver.getId())));
        }
        room.markDrawn();
    }

    /** Devolve o resultado CIFRADO. Só o navegador do participante, com a chave privada, consegue abrir. */
    @Transactional(readOnly = true)
    public String encryptedResult(String roomId, String participantId, String token) {
        Room room = find(roomId);
        Participant p = authenticate(room, participantId, token);
        if (room.getStatus() != Room.Status.DRAWN || p.getResultEnc() == null) {
            throw ApiException.conflict("O sorteio ainda não foi feito.");
        }
        return p.getResultEnc();
    }

    // ---------- contextos de criptografia (AAD) ----------

    public static String roomNameContext(String roomId) {
        return "amigo-secreto/room-name/" + roomId;
    }

    public static String participantNameContext(String roomId, String participantId) {
        return "amigo-secreto/participant-name/" + roomId + "/" + participantId;
    }

    /** Precisa ser igual ao usado em {@code crypto.js}. */
    public static String resultContext(String roomId, String participantId) {
        return "amigo-secreto/result/" + roomId + "/" + participantId;
    }

    // ---------- auxiliares ----------

    private Credentials addParticipant(Room room, String name, String publicKey, boolean admin) {
        String token = Tokens.newSecret();
        Participant p = new Participant(Tokens.newId(), room, publicKey, Tokens.hash(token), admin);
        p.setNameEnc(serverKeys.encrypt(name, participantNameContext(room.getId(), p.getId())));
        room.getParticipants().add(p);
        return new Credentials(p.getId(), token);
    }

    private String nameOf(Participant p) {
        return serverKeys.decrypt(p.getNameEnc(), participantNameContext(p.getRoom().getId(), p.getId()));
    }

    private Room find(String roomId) {
        if (roomId == null || roomId.length() > 32) {
            throw ApiException.notFound();
        }
        return rooms.findById(roomId).orElseThrow(ApiException::notFound);
    }

    private Room findForUpdate(String roomId) {
        if (roomId == null || roomId.length() > 32) {
            throw ApiException.notFound();
        }
        return rooms.findForUpdate(roomId).orElseThrow(ApiException::notFound);
    }

    private static void requireAdmin(Room room, String adminToken) {
        if (!Tokens.matches(adminToken, room.getAdminTokenHash())) {
            throw ApiException.forbidden();
        }
    }

    private static Participant authenticate(Room room, String participantId, String token) {
        return room.getParticipants().stream()
                .filter(p -> p.getId().equals(participantId))
                .filter(p -> Tokens.matches(token, p.getTokenHash()))
                .findFirst()
                .orElseThrow(ApiException::forbidden);
    }

    private static String clean(String value, int max, String field) {
        if (value == null) {
            throw ApiException.badRequest(field + " é obrigatório.");
        }
        String v = Normalizer.normalize(value, Normalizer.Form.NFC)
                .replaceAll("\\p{Cntrl}", "")
                .replaceAll("\\s+", " ")
                .strip();
        if (v.isEmpty()) {
            throw ApiException.badRequest(field + " é obrigatório.");
        }
        if (v.codePointCount(0, v.length()) > max) {
            throw ApiException.badRequest(field + " pode ter no máximo " + max + " caracteres.");
        }
        return v;
    }

    private static String comparable(String name) {
        return Normalizer.normalize(name, Normalizer.Form.NFD)
                .replaceAll("\\p{M}", "")
                .toLowerCase(Locale.ROOT);
    }
}
