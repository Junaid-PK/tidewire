# Security

Please report a vulnerability privately: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue for it.

Tidewire is meant to run on your own computer. Its server listens on `127.0.0.1` only, answers read-only requests, refuses requests from other sites, and contacts only the hosts listed in `server/lib/upstream.js`. Do not put it on a public address.
