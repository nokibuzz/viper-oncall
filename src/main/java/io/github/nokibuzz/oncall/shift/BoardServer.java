package io.github.nokibuzz.oncall.shift;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.util.Map;
import java.util.ConcurrentModificationException;
import java.nio.file.Path;
import io.github.nokibuzz.oncall.knowledge.KnowledgeBase;

public final class BoardServer {
    private static final Map<String, String> ASSETS = Map.of(
            "/", "text/html", "/board.css", "text/css", "/board.js", "text/javascript", "/knowledge.js", "text/javascript", "/assessment.js", "text/javascript");
    private final ShiftReplay replay = new ShiftReplay();
    private final JsonMapper json = JsonMapper.builder().build();

    private final KnowledgeBase knowledge;

    private BoardServer() throws IOException {
        String fallback = System.getProperty("user.home") + "/.local/share/oncall-copilot";
        knowledge = new KnowledgeBase(Path.of(System.getenv().getOrDefault("ONCALL_DATA_DIR", fallback)));
    }

    public static void main(String[] args) throws IOException {
        int port = Integer.parseInt(System.getenv().getOrDefault("ONCALL_PORT", "8741"));
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
        try {
            server.createContext("/", new BoardServer()::handle);
        } catch (IOException | RuntimeException failure) {
            System.err.println("Cannot start the desk. Check the local notes directory and its permissions.");
            server.stop(0);
            return;
        }
        server.start();
        System.out.println("Synthetic shift · http://127.0.0.1:" + server.getAddress().getPort());
    }

    private synchronized void handle(HttpExchange request) throws IOException {
        try (request) {
            String path = request.getRequestURI().getPath();
            String host = "127.0.0.1:" + request.getLocalAddress().getPort();
            var headers = request.getResponseHeaders();
            headers.set("Cache-Control", "no-store");
            headers.set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
            headers.set("X-Content-Type-Options", "nosniff");
            if (!host.equals(request.getRequestHeaders().getFirst("Host"))) {
                request.sendResponseHeaders(403, -1);
                return;
            }
            byte[] response;
            boolean read = request.getRequestMethod().equals("GET");
            if (read && ASSETS.containsKey(path)) {
                headers.set("Content-Type", ASSETS.get(path) + "; charset=utf-8");
                String file = path.equals("/") ? "/index.html" : path;
                try (var stream = BoardServer.class.getResourceAsStream("/desk" + file)) {
                    response = stream.readAllBytes();
                }
            } else if (path.equals("/api/knowledge")) {
                var input = request.getRequestHeaders();
                if (!"desk".equals(input.getFirst("X-Client")) || (!read &&
                        (!"POST".equals(request.getRequestMethod()) || !("http://" + host).equals(input.getFirst("Origin"))))) {
                    request.sendResponseHeaders(403, -1);
                    return;
                }
                headers.set("Content-Type", "application/json");
                try {
                    if (read) response = json.writeValueAsBytes(knowledge.list());
                    else {
                        byte[] data = request.getRequestBody().readNBytes(100001);
                        if (data.length > 100000) {
                            request.sendResponseHeaders(413, -1);
                            return;
                        }
                        response = json.writeValueAsBytes(knowledge.save(data));
                    }
                } catch (ConcurrentModificationException e) {
                    request.sendResponseHeaders(409, -1);
                    return;
                } catch (IOException | RuntimeException e) {
                    request.sendResponseHeaders(read ? 500 : 400, -1);
                    return;
                }
            } else if (read && path.equals("/api/shift")) {
                headers.set("Content-Type", "application/json");
                response = json.writeValueAsBytes(replay.view());
            } else if (request.getRequestMethod().equals("POST") && path.startsWith("/api/")) {
                if (!("http://" + host).equals(request.getRequestHeaders().getFirst("Origin"))) {
                    request.sendResponseHeaders(403, -1);
                    return;
                }
                try {
                    int revision = Integer.parseInt(request.getRequestHeaders().getFirst("X-Revision"));
                    replay.update(path.substring(5), revision);
                } catch (IllegalArgumentException e) {
                    request.sendResponseHeaders(409, -1);
                    return;
                }
                request.sendResponseHeaders(204, -1);
                return;
            } else {
                request.sendResponseHeaders(404, -1);
                return;
            }
            request.sendResponseHeaders(200, response.length);
            request.getResponseBody().write(response);
        }
    }
}
