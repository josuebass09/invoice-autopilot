# Security policy

## Reporting a vulnerability

Please report security issues privately, not in a public issue. Use **Report a vulnerability** in this
repository's [Security tab](https://github.com/josuebass09/invoice-autopilot/security/advisories/new).

Include what you found, how to reproduce it and what an attacker could do with it. I'll reply within a few days
and keep you posted until it's fixed.

## Supported versions

Fixes go to the latest release on `main`.

## How the repository is protected

- CodeQL scans the code on every push and pull request.
- Dependabot opens security updates and weekly dependency updates.
- Secret scanning with push protection blocks commits that contain credentials.
- The deployed system encrypts the invoice inbox and the table with KMS and protects the approvals API with
  Cognito. The infrastructure tests check the most sensitive IAM permissions.
