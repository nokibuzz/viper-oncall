package io.github.nokibuzz.oncall.grooming;

import java.time.Instant;
import java.util.List;
import java.util.Set;

public record Ticket(String id, String key, String typeId, String type, String statusCategory, String priorityId,
                     String title, String description, List<String> components, Set<String> labels,
                     List<String> blockers, int subtasks, Instant createdAt, Instant updatedAt) {}
