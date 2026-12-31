# 002 · Isolate private inputs from the replay

Accepted. Keep operational documents and a local index outside the checkout. Only an explicit validation command reads the index. It checks owner-only permissions and document locations, emits counts and performs no remote reads. The public replay uses a fixed synthetic inventory and fixture.

This separation allows the replay to run without credentials. Local validation cannot establish authorization, freshness or correctness. Future adapters must apply data minimization and redaction before any persistence, tracing or model boundary.

The local knowledge base uses a separate owner-only directory outside Git. It accepts explicitly typed notes. The index, private document contents and connector credentials remain outside that store. Search terms stay in the browser. Any local client with API access can read notes, so use synthetic examples while evaluating the desk.
