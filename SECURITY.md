# Security policy

## Supported versions

Security fixes go into the latest release only.

## Reporting a vulnerability

Please **don't open a public issue** for a security problem. Report it privately through GitHub instead: on the repository's [Security tab](https://github.com/BarakChamo/payload-video-streaming/security/advisories/new), choose **Report a vulnerability**.

Include what's affected, how to reproduce it and what an attacker could do with it. You'll get a reply within a few days. Once a fix is released, the advisory will be published, with credit to you if you'd like it.

## Particularly relevant areas

These are the parts of the plugin that protect your data:

- **Webhook signature verification**, which stops forged status updates.
- **Signed playback tokens and the `access.playback` hook**, which keep private videos private.
- **Endpoint access control**, which governs uploads, sync, captions and downloads.
- **Credential handling.** Provider API tokens and signing keys must never reach the browser or the client config.

**Never include real provider credentials in an issue, a pull request or a test.**
