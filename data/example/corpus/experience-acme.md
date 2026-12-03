---
type: experience
title: Acme
company: Acme
role: Senior Software Engineer
start: 2023-01
end: null
location: Sydney, Australia
anchor: experience-acme
summary: Led the Wishlists migration and owns the shopper-facing saved-items features at a retail marketplace.
achievements:
  - Cut p95 wishlist read latency from 820 ms to 140 ms by leading the move of saved-item lists out of the legacy monolith into a standalone TypeScript service on PostgreSQL, in four stages over ten weeks with zero downtime.
  - Caught three breaking API changes before release by introducing contract tests between the web app and the Wishlists service.
  - Cut the median time to acknowledge an alert from 14 minutes to 5 by writing the team's on-call runbook.
  - Mentored one junior engineer through their first production launch.
---
Acme is a fictional online retail marketplace with about 1.2 million active shoppers. Alex joined in January 2023 as a Senior Software Engineer on the Shopper Experience team of six engineers.

Alex led the Wishlists migration: moving saved-item lists out of the legacy monolith into a standalone TypeScript service backed by PostgreSQL. The cut-over ran in four stages over ten weeks (dual writes, backfill, shadow reads, traffic switch) with zero downtime. p95 read latency for a wishlist dropped from 820 ms to 140 ms.

Other work at Acme:
- Introduced contract tests between the web app and the Wishlists service, which caught three breaking API changes before release.
- Wrote the team's runbook for on-call rotations and cut the median time to acknowledge an alert from 14 minutes to 5.
- Mentored one junior engineer through their first production launch.

Stack: TypeScript, React, Node.js, PostgreSQL, Docker, AWS (ECS and RDS), Terraform.
