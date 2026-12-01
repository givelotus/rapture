#!/bin/sh
set -eu

wordmark=$1
output=$2

convert -size 1200x630 xc:'#0b0f17' \
    \( "$wordmark" -resize 1040x \) \
    -geometry +80+70 -compose Screen -composite \
    -fill none -stroke '#8f6c46' -strokewidth 1 \
    -draw 'roundrectangle 34,34 1165,595 15,15' \
    -stroke '#674c34' -draw 'line 485,448 715,448' \
    -stroke none -fill '#e8bc70' -gravity South \
    -font /usr/share/fonts/truetype/liberation2/LiberationSerif-Regular.ttf \
    -pointsize 42 -annotate +0+106 'Private messages. Real stakes.' \
    -strip -define png:exclude-chunks=date,time "PNG24:$output"
