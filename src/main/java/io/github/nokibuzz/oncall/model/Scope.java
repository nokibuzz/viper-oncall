package io.github.nokibuzz.oncall.model;

import java.util.List;

public record Scope(String service, String environment, String region) {
    public Scope {
        for (String name : List.of(service, environment, region)) {
            if (!name.matches("[A-Za-z0-9_.-]{1,80}")) throw new IllegalArgumentException("Invalid scope");
        }
    }
}
