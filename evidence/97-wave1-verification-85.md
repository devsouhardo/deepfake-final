# #97 verification — #85 (thumbnail gate mismatch)

Run 2026-09-07/08, items 1 and 3 done by an Orca-dispatched Claude worker (run
`run_c7afe53c1760`, task `task_43d064872ca6`) in parallel with #82's worker and the
coordinator's own #92 work. Item 2 was already confirmed in an earlier session (real scan's
`GET /v1/me/checks` returned a live `thumbnail_url` under the current both-set config).

## Item 3 — startup validator refuses to boot on a bad pairing: CONFIRMED with real logs

Deployed a `--no-traffic` revision of `odin-backend` with `THUMBNAIL_CDN_BASE` removed
(`GCS_THUMBNAILS_BUCKET` left set) via `gcloud run services update --no-traffic
--revision-suffix=verify85mismatch --tag=verify85mismatch --remove-env-vars=THUMBNAIL_CDN_BASE`.
Deployment failed; Cloud Run logs show the actual exception, not just a generic health-check
timeout:

```
File ".../config.py", line 183, in get_settings
    return Settings()
pydantic_core._pydantic_core.ValidationError: 1 validation error for Settings
  Value error, THUMBNAIL_CDN_BASE must be set when GCS_THUMBNAILS_BUCKET is set
Container called exit(1).
Default STARTUP TCP probe failed ... The instance was not started.
```

`gcloud run revisions describe` confirmed `Ready: False`, `reason: HealthCheckContainerError`.
This is `config.py`'s `model_validator` firing exactly as designed.

## Item 1 — 200 with `thumbnail_url: null` under mismatched config: **not verifiable as literally specified — proved why, verified the reachable equivalent instead**

`main.py` builds the app (`create_app()` → `get_settings()` → `Settings()`) unconditionally at
**module import time** — the identical call path that raises in item 3. A revision mismatched
enough to demonstrate item 1 therefore *always* crash-loops per item 3; there is no live boot
state where `/v1/me/checks` is reachable and the mismatch is simultaneously active. Confirmed
empirically rather than assumed from reading the code: `curl` against the mismatched
revision's own tagged URL returned `503 Service Unavailable` (zero healthy instances — never
reached the app).

The only place item 1's exact scenario is reachable at all is
`backend/tests/test_thumbnail_url_gating.py`, which deliberately constructs a valid `Settings`
object first (satisfying the constructor-time validator) then mutates `thumbnail_cdn_base`
post-construction to bypass it — the same workaround the validator's own design forces on
anyone testing this state. Re-ran it fresh against `dev` tip:

```
test_bucket_set_without_cdn_base_returns_200_with_null_thumbnail PASSED
test_bucket_and_cdn_base_set_builds_url PASSED
test_single_bad_row_does_not_fail_page_with_good_rows PASSED
test_settings_rejects_bucket_without_cdn_base PASSED
4 passed
```

**Verdict**: item 1 is verified at the only level where it's reachable (unit/TestClient), and
that verification is green. It cannot be observed against a live Cloud Run instance by
construction of the validator itself — which is arguably a stronger guarantee than a live
200 would have been (the mismatched state literally cannot serve traffic at all).

## Live-traffic safety

Serving revision `odin-backend-00017-wlb` held 100% traffic before, during, and after this
run (checked via `gcloud run services describe ... status.traffic` at each step). The failed
mismatch revision was deleted. One harmless `--no-traffic`, 0%-share revision
(`odin-backend-verify85cleanup`) remains — Cloud Run refuses to delete whichever revision is
currently "latest created," and creating a healthy revision (config identical to the live one,
used only to un-stick that restriction) was the only way to free the broken one for deletion.
It poses no risk and will be superseded by the next real deploy.

## Not verified

- Nothing outstanding for item 3. Item 1's live-200 scenario is confirmed unreachable by
  construction rather than directly observed — see above; the unit-level equivalent is green.
