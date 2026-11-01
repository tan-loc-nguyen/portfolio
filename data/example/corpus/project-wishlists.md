---
type: project
title: Wishlists service
summary: A standalone service that lets shoppers save and share lists of items, migrated out of a retail monolith with zero downtime.
tech:
  - TypeScript
  - Node.js
  - PostgreSQL
  - Docker
url: https://example.com/projects/wishlists
repo: https://example.com/alex-example/wishlists
order: 1
anchor: project-wishlists
---
Wishlists lets shoppers save items, organise them into named lists and share a list through a link. Alex led the Wishlists migration at Acme, taking the feature out of the legacy monolith and into its own service.

How the migration worked:
1. Dual writes: every change was written to both the old tables and the new PostgreSQL schema.
2. Backfill: about 9 million existing list items were copied in batches during off-peak hours.
3. Shadow reads: the new service answered every read in parallel and mismatches were logged and fixed until the diff was empty.
4. Traffic switch: reads moved over gradually, 1%, 10%, 50%, then 100%, with a one-line rollback at each step.

Result: p95 read latency fell from 820 ms to 140 ms, there was no downtime, and the monolith's wishlist code was deleted two sprints later. The main lesson was that the shadow-read stage found two data-shape bugs that tests had missed.
