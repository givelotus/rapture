# The lotus-release build context contains the commissioned seed archive and
# its Ubuntu protobuf ABI package. Both inputs are pinned before extraction.
ARG LOTUS_RUNTIME_IMAGE=debian:trixie-slim@sha256:ab3b3c8c5159eebfca4376430132d53c4d425f869c765ecbe47177a030da575d
FROM ${LOTUS_RUNTIME_IMAGE} AS unpack
COPY --from=lotus-release lotus-v2-temporary-testnet-81854d7c8028-linux-amd64.tar.gz /release/lotus.tar.gz
COPY --from=lotus-release libprotobuf32t64_3.21.12-8.2ubuntu0.4_amd64.deb /release/protobuf.deb
WORKDIR /release
RUN printf '%s  lotus.tar.gz\n%s  protobuf.deb\n' \
      6aa68802ecaf26db2071c48202a6f85b125319aee030d1141544232e86f4f1e4 \
      765aec7fc6c7c14aea8d10677c17617d71acc5103ad580f0e97bff903acccdaf \
      | sha256sum --check --strict \
    && tar -xzf lotus.tar.gz \
    && dpkg-deb -x protobuf.deb runtime \
    && cd lotusd-81854d7c8028-linux-amd64 \
    && sha256sum --check --strict SHA256SUMS

FROM ${LOTUS_RUNTIME_IMAGE}
COPY --from=unpack /release/lotusd-81854d7c8028-linux-amd64/lotusd /usr/local/bin/lotusd
COPY --from=unpack /release/lotusd-81854d7c8028-linux-amd64/lotus-cli /usr/local/bin/lotus-cli
COPY --from=unpack /release/lotusd-81854d7c8028-linux-amd64/COPYING /usr/share/doc/lotus-peer/COPYING
COPY --from=unpack /release/lotusd-81854d7c8028-linux-amd64/network-profile.json /usr/share/lotus-peer/network-profile.json
COPY --from=unpack /release/runtime/usr/lib/x86_64-linux-gnu/libprotobuf.so.32.0.12 /usr/local/lib/libprotobuf.so.32
RUN ldconfig && /usr/local/bin/lotusd --version
ENV HOME=/data
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/lotusd"]
