# sh build.sh  → out/netport-film.mp4. Put voice lines in vo/<scene id>.wav first (ids are in script.json).
set -e; python sound.py timing; node render.mjs & A=$!; python sound.py & B=$!; wait $A; wait $B
ffmpeg -v error -y -i out/picture.mp4 -i out/sound.wav -c:v copy -ar 48000 -c:a aac -b:a 160k -movflags +faststart -shortest out/netport-film.mp4
# lighter copies for the website, and the still shown before it plays
W=../../public/site; T="-c:v libx264 -preset slow -pix_fmt yuv420p -movflags +faststart"
ffmpeg -v error -y -i out/netport-film.mp4 $T -crf 27 -c:a aac -b:a 128k $W/netport-film-1080.mp4
ffmpeg -v error -y -i out/netport-film.mp4 -vf scale=1280:-2:flags=lanczos $T -crf 27 -c:a aac -b:a 96k $W/netport-film-720.mp4
ffmpeg -v error -y -ss 1.7 -i out/netport-film.mp4 -frames:v 1 -vf "crop=1920:1080,scale=1600:-1" -q:v 80 $W/film-poster.webp
rm -f out/picture.mp4
