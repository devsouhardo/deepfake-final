# #97 wave-2 verification — #86 (base64 422)

Run 2026-09-08, by an Orca-dispatched Claude worker (run `run_3a3c305bbb4d`, task
`task_0a7a9a310cbc`), against live `odin-backend` (revision `odin-backend-00017-wlb`, dev tip).

## Item 1 — malformed base64 returns 422, not 500: CONFIRMED

```
$ curl -i -X POST .../v1/videos/verify-97-86-malformed/frames ... (image_base64: "not-valid-base64!!!")
HTTP/2 422
{"detail":"Frame 1 has invalid image_base64"}
```

Fails at `decode_image_base64`'s `binascii.Error` handling before any agent/Gemini call is
attempted — no cost, no job created.

## Item 2 — a real valid scan still uploads normally (no over-rejection): CONFIRMED

One fresh real single-frame request (tiny 1x1 PNG) against the same live backend:

```
HTTP/2 200
{"ok":true,"video_id":"verify-97-86-valid","scan_id":"verify-97-86-scan-valid",
 "stored_frames":1,"job_id":"8382034e-0ac2-43a0-8ab7-64abe28ece7f","job_created":true}
```

Matches the pattern already established repeatedly in
`evidence/97-wave1-verification-{78,82}.md`; `validate=True` is not over-rejecting legitimate
frames.

## Not verified

Nothing outstanding — both items fully confirmed live against the real deployed backend.
