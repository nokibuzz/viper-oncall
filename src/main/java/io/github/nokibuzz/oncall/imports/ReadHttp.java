package io.github.nokibuzz.oncall.imports;

import tools.jackson.databind.JsonNode;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.http.*;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.*;
import java.util.concurrent.Flow;

final class ReadHttp {
    private static final int MAX_RESPONSE_BYTES = 2_000_000;
    private final HttpClient client;
    private final Duration timeout;
    record Response(JsonNode body, HttpHeaders headers) {}

    ReadHttp(Duration timeout) {
        this.timeout = timeout;
        this.client = HttpClient.newBuilder().connectTimeout(timeout).followRedirects(HttpClient.Redirect.NEVER).build();
    }

    static String basic(String email, String token) {
        credential(email);
        credential(token);
        if (email.indexOf(':') >= 0) throw new IllegalArgumentException("Invalid credential");
        return "Basic " + Base64.getEncoder().encodeToString((email + ":" + token).getBytes(StandardCharsets.UTF_8));
    }

    static String credential(String value) {
        if (value == null || value.isBlank() || value.chars().anyMatch(Character::isISOControl))
            throw new IllegalArgumentException("Missing or invalid credential");
        return value;
    }

    Response json(String service, HttpRequest.Builder builder) throws IOException, InterruptedException {
        var pending = client.sendAsync(builder.timeout(timeout).build(), response -> response.statusCode() == 200 ?
                new LimitedBody() : HttpResponse.BodySubscribers.replacing(new byte[0]));
        HttpResponse<byte[]> response;
        try {
            response = pending.get(timeout.toMillis(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            pending.cancel(true);
            throw new JiraSearch.Failure(service + " search timed out. Retry the snapshot.");
        } catch (InterruptedException e) {
            pending.cancel(true);
            throw e;
        } catch (ExecutionException e) {
            if (e.getCause() instanceof HttpTimeoutException)
                throw new JiraSearch.Failure(service + " search timed out. Retry the snapshot.");
            throw new JiraSearch.Failure(service + " did not return a complete response within the configured limits.");
        }
        switch (response.statusCode()) {
            case 200 -> {
                try {
                    return new Response(MaskedReplay.JSON.readTree(response.body()), response.headers());
                } catch (RuntimeException e) {
                    throw new JiraSearch.Failure(service + " returned an invalid JSON response.");
                }
            }
            case 401, 403 -> throw new JiraSearch.Failure(service + " denied access. Check the token and read permissions.");
            case 429 -> throw new JiraSearch.Failure(service + " rate limited the search. Wait before retrying.");
            default -> throw new JiraSearch.Failure(service + " returned HTTP " + response.statusCode() + ".");
        }
    }

    private static final class LimitedBody implements HttpResponse.BodySubscriber<byte[]> {
        private final CompletableFuture<byte[]> body = new CompletableFuture<>();
        private final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        private Flow.Subscription subscription;

        @Override public CompletionStage<byte[]> getBody() { return body; }
        @Override public void onSubscribe(Flow.Subscription subscription) {
            this.subscription = subscription;
            subscription.request(1);
        }
        @Override public void onNext(List<ByteBuffer> buffers) {
            for (var buffer : buffers) {
                if (buffer.remaining() > MAX_RESPONSE_BYTES - bytes.size()) {
                    subscription.cancel();
                    body.completeExceptionally(new IOException("Jira response exceeds size limit"));
                    return;
                }
                var chunk = new byte[buffer.remaining()];
                buffer.get(chunk);
                bytes.writeBytes(chunk);
            }
            subscription.request(1);
        }
        @Override public void onError(Throwable failure) { body.completeExceptionally(failure); }
        @Override public void onComplete() { body.complete(bytes.toByteArray()); }
    }
}
