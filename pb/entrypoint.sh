#!/bin/sh
set -e # exit on any non-zero status (error)

# Downloads the pinned PocketBase release if it isn't already here, then runs
# the container's main command. PocketBase is used as a stock binary - all
# customization lives in pb_hooks/*.pb.js and pb_migrations/*.js.
DIR=$(dirname $0)
cd $DIR
PB_VERSION=${PB_VERSION:-"0.40.1"}
PB_ARCH=${PB_ARCH:-"linux_amd64"}
CMD=$@

CMD=${CMD:-"./pocketbase serve --automigrate=false --dev --http 0.0.0.0:8090"}
if [ ! -x "pocketbase" ] || [ "`./pocketbase --version`" != "pocketbase version $PB_VERSION" ]; then
  echo "Fetching Pocketbase version: $PB_VERSION, architecture: $PB_ARCH"

  url="https://github.com/pocketbase/pocketbase/releases/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_${PB_ARCH}.zip"
  wget -q "$url" -O /tmp/pb.zip
  unzip -o /tmp/pb.zip pocketbase
fi

exec $CMD
