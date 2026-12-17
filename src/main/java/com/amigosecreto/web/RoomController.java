package com.amigosecreto.web;

import com.amigosecreto.service.RoomService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * API da aplicação. Segredos (tokens) viajam em cabeçalhos, nunca na URL, para não irem parar em logs.
 */
@RestController
@RequestMapping("/api/rooms")
public class RoomController {

    static final String ADMIN_TOKEN = "X-Admin-Token";
    static final String PARTICIPANT_ID = "X-Participant-Id";
    static final String PARTICIPANT_TOKEN = "X-Participant-Token";

    private final RoomService service;

    public RoomController(RoomService service) {
        this.service = service;
    }

    public record CreateRoomRequest(String roomName, String adminName, String publicKey) {}

    public record JoinRequest(String name, String publicKey) {}

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public RoomService.CreatedRoom create(@RequestBody CreateRoomRequest req) {
        return service.create(req.roomName(), req.adminName(), req.publicKey());
    }

    @GetMapping("/{roomId}")
    public RoomService.RoomView view(@PathVariable String roomId) {
        return service.view(roomId);
    }

    @PostMapping("/{roomId}/participants")
    @ResponseStatus(HttpStatus.CREATED)
    public RoomService.Credentials join(@PathVariable String roomId, @RequestBody JoinRequest req) {
        return service.join(roomId, req.name(), req.publicKey());
    }

    @GetMapping("/{roomId}/me")
    public RoomService.MeView me(@PathVariable String roomId,
                                 @RequestHeader(PARTICIPANT_ID) String participantId,
                                 @RequestHeader(PARTICIPANT_TOKEN) String token) {
        return service.me(roomId, participantId, token);
    }

    @DeleteMapping("/{roomId}/participants/{participantId}")
    public ResponseEntity<Void> remove(@PathVariable String roomId,
                                       @PathVariable String participantId,
                                       @RequestHeader(ADMIN_TOKEN) String adminToken) {
        service.remove(roomId, adminToken, participantId);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/{roomId}/draw")
    public ResponseEntity<Void> draw(@PathVariable String roomId,
                                     @RequestHeader(ADMIN_TOKEN) String adminToken) {
        service.draw(roomId, adminToken);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/{roomId}/result")
    public Map<String, String> result(@PathVariable String roomId,
                                      @RequestHeader(PARTICIPANT_ID) String participantId,
                                      @RequestHeader(PARTICIPANT_TOKEN) String token) {
        return Map.of("encryptedResult", service.encryptedResult(roomId, participantId, token));
    }
}
