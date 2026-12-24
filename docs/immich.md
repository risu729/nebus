# Immich feasibility

**Not planned for now.** On 2026-12-24 at 14:21 UTC (23:21 JST) the owner
decided to leave Immich for the time being, after the study below. Nothing was
deployed on the cluster.

[Issue 157](https://github.com/risu729/nebus/issues/157) asked whether Immich
could replace Google Photos on nebus. Storage and its cost are the main
obstacle. Start again from the size of the photo library.

## Storage and cost

Immich keeps originals and generated files on a filesystem and
[expects 10–20% on top of the library](https://docs.immich.app/install/requirements/)
for generated files. Each node has about 29 GB outside EPHEMERAL
([cluster](cluster.md#template)). With that overhead, a library above about
24 GB does not fit on a node, and one above about 41 GB does not fit in the 50
GB of free block storage that remain. The library's size was not known.

| Library | Block volume per month | R2 backup per month | Total |
| --- | --- | --- | --- |
| 100 GB | $1.79 | $1.67 | $3.45 |
| 400 GB | $10.97 | $7.22 | $18.18 |
| 2 TB | $59.93 | $36.82 | $96.74 |

These are calculations from prices read on 2026-12-24, not quotes. They favor
nebus:

- The block volume holds 120% of the library at the lowest performance level,
  [$0.0255 per GB](https://apexapps.oracle.com/pls/apex/cetools/api/v1/products/?partNumber=B91961&currencyCode=USD).
  All of the remaining 50 GB of the
  [free allowance](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
  goes to Immich.
- R2 holds one copy of the originals at $0.0185 per GB, the
  [rate for existing subscriptions from 2027-03-15](https://developers.cloudflare.com/r2/pricing/),
  and all of its free 10 GB goes to Immich.

## Compute

Immich asks for at least 6 GB of memory and 2 cores, or
[4 GB without machine learning](https://docs.immich.app/install/requirements/).
Only `nebus-1` has 2 cores, and a [runner](arc.md#capacity) there can take one
of them and up to 4 GiB. During a drain of `nebus-1` no remaining node meets
the minimum.

On 2026-12-24 Immich 4.0.0 was measured with Docker on an x86-64 cloud machine
with 4 CPUs. **It was not measured on Arm64.** Official Arm64 images exist. The
input was 60 synthetic 12-megapixel JPEG files, 127 MB in total, without faces
or videos. PostgreSQL 19 with VectorChord 1.5.0 and Valkey 9.2.2 ran beside it.
The figures are the highest `docker stats` samples.

| Run | Server | Machine learning | PostgreSQL |
| --- | --- | --- | --- |
| Upload and thumbnails without machine learning, server at 1 CPU and 1.5 GiB | 1016 MiB | Off | 623 MiB |
| Search, face detection and text recognition only, server and machine learning at 2 CPUs and 4 GiB each | 844 MiB | 1626 MiB | 253 MiB |

Without machine learning the 60 photos took 54 seconds. Generated images took
22 MB, 17% of the originals. The downloaded models took 2.3 GB. The memory for
matching faces and for transcoding video remains unknown.

## Database

- Immich 4.0.0 needs the
  [VectorChord extension](https://docs.immich.app/administration/postgres-standalone/)
  in `shared_preload_libraries` and accepts PostgreSQL 14 to 19. An
  [image for CloudNativePG](https://github.com/tensorchord/cloudnative-vectorchord)
  exists for Arm64 with PostgreSQL 18.
- It started and processed the photos with a role that is not a superuser, once
  a superuser had created the `vchord` and `earthdistance` extensions. Its
  documentation says updates then often need manual steps, and that its own
  automatic database backup needs a superuser.
- A library preloaded for one application affects every database on the
  [shared cluster](https://github.com/risu729/nebus/issues/199). Prefer a
  separate PostgreSQL cluster if this is taken up again.
- Valkey ran with its default settings. Recovery of its queue was not tested.
