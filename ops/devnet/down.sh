#!/usr/bin/env bash
# Stops the local test network, keeping its data.
. /opt/showup/devnet-env.sh
cd /opt/showup/tools
offckb fiber stop || true
offckb node stop || true
