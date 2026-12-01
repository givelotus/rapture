# Rapture Lotus v2 testnet peer

This image packages the daemon and CLI supplied with the commissioned
temporary testnet profile. The release metadata identifies upstream source
commit `81854d7c802842f165da86273480f8d73f8021cd`. It designates this artifact
for a private rehearsal. The GKE peer and its Chronik interface are private.

Retrieve the approved archive and its matching Ubuntu protobuf ABI package
from the operator's input store listed in the deployment runbook. Place
only those two files in the local build context supplied below. The
Dockerfile verifies both external SHA-256 values and then checks the
archive's inner checksums before packaging the daemon.

```sh
docker buildx build --load --platform linux/amd64 \
  --build-context "lotus-release=$lotus_release_context" \
  --file deploy/lotus-peer/Dockerfile \
  --tag rapture-lotus-peer:verified .
docker run --rm --network=none rapture-lotus-peer:verified --version
```

Publish the verified image to the deployment registry and record its
digest. The shared cluster repository owns the matching daemon arguments,
retained PVC, and private networking.
