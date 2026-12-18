#!/bin/bash
set -euo pipefail

archives="$(cd "$1" && pwd)"
build_dir="$2"
mkdir -p "$build_dir"
cd "$build_dir"
build_dir="$PWD"
prefix="$build_dir/local"
jobs="${BUILD_JOBS:-3}"

tar xf "$archives/pkgconf-2.3.0.tar.xz"
tar xf "$archives/libogg-1.3.5.tar.xz"
tar xf "$archives/libvorbis-1.3.7.tar.xz"
tar xf "$archives/ffmpeg-6.1.1.tar.xz"

(
  cd pkgconf-2.3.0
  ./configure --prefix="$prefix"
  make -j"$jobs"
  make install
)
(
  cd libogg-1.3.5
  ./configure --prefix="$prefix" --disable-shared --enable-static
  make -j"$jobs"
  make install
)
(
  cd libvorbis-1.3.7
  # This legacy compiler flag is rejected by current Apple linkers.
  sed -i.bak "s/-force_cpusubtype_ALL//g" configure
  PKG_CONFIG="$prefix/bin/pkgconf" PKG_CONFIG_PATH="$prefix/lib/pkgconfig" ./configure --prefix="$prefix" --with-ogg="$prefix" --disable-shared --enable-static
  make -j"$jobs" CPPFLAGS="-I$prefix/include" LDFLAGS="-L$prefix/lib"
  make install CPPFLAGS="-I$prefix/include" LDFLAGS="-L$prefix/lib"
)
(
  cd ffmpeg-6.1.1
  PKG_CONFIG_PATH="$prefix/lib/pkgconfig" ./configure --prefix="$prefix" \
    --arch=x86_64 --cpu=generic --target-os=darwin \
    --pkg-config="$prefix/bin/pkgconf" --pkg-config-flags=--static --disable-autodetect --disable-x86asm --disable-doc --disable-debug \
    --disable-ffplay --disable-ffprobe --disable-network \
    --disable-everything --enable-ffmpeg --enable-swresample --enable-avdevice \
    --enable-libvorbis --extra-cflags="${CFLAGS:-} -I$prefix/include" --extra-ldflags="${LDFLAGS:-} -L$prefix/lib" \
    --enable-protocol=file,pipe \
    --enable-indev=lavfi \
    --enable-demuxer=wav,aiff,flac,mp3,ogg,mov,aac,matroska,caf,au,pcm_f32le \
    --enable-decoder='pcm_*,adpcm_*,flac,mp3,vorbis,opus,aac,alac' \
    --enable-parser=aac,flac,mpegaudio,opus,vorbis \
    --enable-muxer=wav,flac,ogg,pcm_f32le,null,rawvideo \
    --enable-encoder=pcm_s16le,pcm_s24le,pcm_f32le,pcm_f64le,flac,libvorbis,rawvideo \
    --enable-filter='abuffer,abuffersink,join,aevalsrc,aformat,aresample,asetrate,asetpts,asplit,atrim,pan,volume,showspectrum,vstack'
  make -j"$jobs" ffmpeg
)
