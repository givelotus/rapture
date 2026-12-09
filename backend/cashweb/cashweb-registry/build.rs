use std::io::Result;

fn main() -> Result<()> {
    prost_build::compile_protos(
        &[
            "proto/registry.proto",
            "proto/broadcast.proto",
            "proto/evm_message.proto",
            "proto/topic_message.proto",
            "proto/evm_profile.proto",
            "proto/lotus_index.proto",
        ],
        &["proto/", "../cashweb-payload/proto/"],
    )?;
    Ok(())
}
