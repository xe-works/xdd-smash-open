# Deployment

There are two ways to run xdd-smash in production.

## Run it yourself

The code in this repository is all you need, and it is yours to run under Apache 2.0. Deployment scripts and infrastructure are not part of the project, so the setup is your own.

- **How we run it**, in short: [README, "Running it in production"](../README.md#running-it-in-production). One Node process per CPU core, each on its own port (`PORT`) or unix socket (`SOCKET`), nginx in front.
- **What to close before exposing it**: [README, "Before you expose it"](../README.md#before-you-expose-it).
- **Monitoring**: [metrics.md](metrics.md).

## Managed smash

xdd runs it for you as a paid service: we manage the infrastructure, deploy your features after review, monitor the fleet and own uptime. Your code stays in your repository.

To ask about it, write to dima@xe.works. How review and deployment work once you are a client is in [CONTRIBUTING.md](../CONTRIBUTING.md#for-clients-running-xdd-smash).
