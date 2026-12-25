# Deployment

There is no public deployment guide yet. What exists today:

- **How we run it**, in short: [README, "Running it in production"](../README.md#running-it-in-production). One Node process per CPU core, each on its own port (`PORT`) or unix socket (`SOCKET`), nginx in front.
- **What to close before exposing it**: [README, "Before you expose it"](../README.md#before-you-expose-it).
- **Monitoring**: [metrics.md](metrics.md).

The scripts xdd uses for the deployments it hosts live in a private repository and are not part of this project. If xdd hosts your deployment, they are run for you; see [CONTRIBUTING.md](../CONTRIBUTING.md#for-clients-running-xdd-smash).
