# sh features/build.sh  → features/out/netport-features-film.mp4. Record the voice first, see ../voice.py.
set -e; cd "$(dirname "$0")/.."; python features/sound.py timing; FILM=features node render.mjs & A=$!; python features/sound.py & B=$!; wait $A; wait $B
ffmpeg -nostdin -v error -y -i features/out/picture.mp4 -i features/out/sound.wav -c:v libx264 -preset slow -crf 24 -pix_fmt yuv420p -c:a aac -b:a 160k -movflags +faststart -shortest features/out/netport-features-film.mp4
rm -f features/out/picture.mp4
# lighter copies for the website, and the still shown before it plays
W=../../public/site; T="-c:v libx264 -preset medium -pix_fmt yuv420p -movflags +faststart"; F=features/out/netport-features-film.mp4
ffmpeg -nostdin -v error -y -i $F $T -crf 28 -c:a aac -b:a 128k $W/netport-features-1080.mp4
ffmpeg -nostdin -v error -y -i $F -vf scale=1280:-2:flags=lanczos $T -crf 27 -c:a aac -b:a 96k $W/netport-features-720.mp4
ffmpeg -nostdin -v error -y -ss 17.2 -i $F -frames:v 1 -vf scale=1600:-1 -q:v 80 $W/features-poster.webp
