package com.amigosecreto;

import com.amigosecreto.crypto.HybridCrypto;
import com.amigosecreto.service.RoomService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:amigo-test;DB_CLOSE_DELAY=-1",
        "amigo.key-file=target/test-data/server-key.enc",
        "amigo.key-password=senha-de-teste"
})
@AutoConfigureMockMvc
class AmigoSecretoFlowTest {

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;

    record Person(String name, KeyPair keys, String id, String token) {}

    @Test
    void fluxoCompletoComResultadosQueSoODonoAbre() throws Exception {
        // Administrador cria a sala
        KeyPair adminKeys = rsa();
        JsonNode created = postJson("/api/rooms", Map.of(
                "roomName", "Família Silva 2026", "adminName", "Ana", "publicKey", pub(adminKeys)), 201);
        String roomId = created.get("roomId").asText();
        String adminToken = created.get("adminToken").asText();
        List<Person> people = new ArrayList<>();
        people.add(new Person("Ana", adminKeys,
                created.get("participant").get("participantId").asText(),
                created.get("participant").get("participantToken").asText()));

        // Com 2 pessoas o sorteio é recusado
        people.add(join(roomId, "Bruno"));
        mvc.perform(post("/api/rooms/" + roomId + "/draw").header("X-Admin-Token", adminToken))
                .andExpect(status().isConflict());

        people.add(join(roomId, "Carla"));
        people.add(join(roomId, "Diego"));
        people.add(join(roomId, "Érica"));

        // Nome repetido (ignorando acento e caixa) é recusado
        postJson("/api/rooms/" + roomId + "/participants",
                Map.of("name", "erica", "publicKey", pub(rsa())), 409);

        // Admin remove alguém
        Person extra = join(roomId, "Intruso");
        mvc.perform(delete("/api/rooms/" + roomId + "/participants/" + extra.id())
                        .header("X-Admin-Token", adminToken))
                .andExpect(status().isNoContent());

        // Quem não é admin não sorteia
        mvc.perform(post("/api/rooms/" + roomId + "/draw").header("X-Admin-Token", people.get(1).token()))
                .andExpect(status().isForbidden());

        mvc.perform(post("/api/rooms/" + roomId + "/draw").header("X-Admin-Token", adminToken))
                .andExpect(status().isNoContent());

        // Sorteio não pode ser refeito e ninguém entra depois
        mvc.perform(post("/api/rooms/" + roomId + "/draw").header("X-Admin-Token", adminToken))
                .andExpect(status().isConflict());
        postJson("/api/rooms/" + roomId + "/participants", Map.of("name", "Atrasado", "publicKey", pub(rsa())), 409);

        // Cada um abre o seu com a própria chave privada
        Map<String, String> drawn = new HashMap<>();
        Map<String, String> ciphertexts = new HashMap<>();
        for (Person p : people) {
            String enc = result(roomId, p.id(), p.token());
            ciphertexts.put(p.name(), enc);
            drawn.put(p.name(), HybridCrypto.decrypt(p.keys().getPrivate(), enc,
                    RoomService.resultContext(roomId, p.id())));
        }
        Set<String> names = new HashSet<>(drawn.keySet());
        assertThat(drawn).hasSize(5);
        assertThat(new HashSet<>(drawn.values())).isEqualTo(names);        // todos foram tirados uma vez
        drawn.forEach((giver, receiver) -> assertThat(giver).isNotEqualTo(receiver)); // ninguém tira a si mesmo

        // O resultado de uma pessoa NÃO abre com a chave de outra
        Person ana = people.get(0);
        Person bruno = people.get(1);
        assertThatThrownBy(() -> HybridCrypto.decrypt(bruno.keys().getPrivate(), ciphertexts.get("Ana"),
                RoomService.resultContext(roomId, ana.id()))).isInstanceOf(IllegalStateException.class);

        // Ninguém busca o resultado de outra pessoa sem o token dela (inclusive o admin)
        mvc.perform(get("/api/rooms/" + roomId + "/result")
                        .header("X-Participant-Id", bruno.id()).header("X-Participant-Token", adminToken))
                .andExpect(status().isForbidden());

        // No banco não existe nenhum nome em texto puro
        List<String> dump = new ArrayList<>();
        jdbc.queryForList("select name_enc from rooms").forEach(r -> dump.add(String.valueOf(r.get("NAME_ENC"))));
        jdbc.queryForList("select name_enc, result_enc, token_hash from participants")
                .forEach(r -> dump.add(r.values().toString()));
        String all = String.join("|", dump);
        for (String n : List.of("Família Silva", "Ana", "Bruno", "Carla", "Diego", "Érica")) {
            assertThat(all).doesNotContain(n);
        }
        assertThat(all).doesNotContain(adminToken).doesNotContain(bruno.token());
    }

    @Test
    void cabecalhosDeSeguranca() throws Exception {
        mvc.perform(get("/index.html"))
                .andExpect(status().isOk())
                .andExpect(header().string("Content-Security-Policy",
                        org.hamcrest.Matchers.containsString("script-src 'self'")))
                .andExpect(header().string("X-Frame-Options", "DENY"));
    }

    @Test
    void chavePublicaInvalidaERecusada() throws Exception {
        postJson("/api/rooms", Map.of("roomName", "X", "adminName", "Y", "publicKey", "lixo"), 400);
    }

    // ---------- auxiliares ----------

    private Person join(String roomId, String name) throws Exception {
        KeyPair kp = rsa();
        JsonNode r = postJson("/api/rooms/" + roomId + "/participants", Map.of("name", name, "publicKey", pub(kp)), 201);
        return new Person(name, kp, r.get("participantId").asText(), r.get("participantToken").asText());
    }

    private String result(String roomId, String id, String token) throws Exception {
        String body = mvc.perform(get("/api/rooms/" + roomId + "/result")
                        .header("X-Participant-Id", id).header("X-Participant-Token", token))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return json.readTree(body).get("encryptedResult").asText();
    }

    private JsonNode postJson(String url, Object body, int expected) throws Exception {
        String res = mvc.perform(post(url).contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(body)))
                .andExpect(status().is(expected))
                .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
        return res.isEmpty() ? null : json.readTree(res);
    }

    private static KeyPair rsa() throws Exception {
        KeyPairGenerator g = KeyPairGenerator.getInstance("RSA");
        g.initialize(2048);
        return g.generateKeyPair();
    }

    private static String pub(KeyPair kp) {
        return Base64.getEncoder().encodeToString(kp.getPublic().getEncoded());
    }
}
