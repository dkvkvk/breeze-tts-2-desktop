// Both media sources stay in the renderer. Never read video bytes or send a path to the host.
export function monitor(root, api, position, onDuration, message) {
  const { blobRegistry } = api.core;
  const get = id => root.querySelector('#vd-' + id);
  const video = get('video'), review = get('review');
  let file, audio, movieURL, trackURL, context, gain;
  let visible = !root.hidden, resumeAt = 0, frame;

  function release(player, url) {
    if (!url) return;
    player.pause();
    player.removeAttribute('src');
    player.load();
    blobRegistry.revoke(url);
  }

  function attach() {
    if (!visible) return;
    if (file && !movieURL) video.src = movieURL = blobRegistry.create(file, api.id);
    if (audio && !trackURL) review.src = trackURL = blobRegistry.create(audio, api.id);
    review.hidden = !trackURL || !!movieURL;
    video.hidden = !movieURL;
    get('placeholder').hidden = !!movieURL;
  }

  function detach() {
    stopFrames();
    if (movieURL || trackURL) resumeAt = (movieURL ? video : review).currentTime;
    release(video, movieURL);
    release(review, trackURL);
    movieURL = trackURL = null;
  }

  function mix() {
    if (!context) {
      context = new AudioContext();
      gain = context.createGain();
      context.createMediaElementSource(review).connect(gain).connect(context.destination);
      gain.gain.value = get('volume').valueAsNumber / 100;
      review.volume = 1;
    }
    if (context.state === 'suspended') context.resume().catch(() => {});
  }

  function sync(force = false) {
    if (!movieURL || !trackURL) return;
    review.playbackRate = video.playbackRate;
    if (force || Math.abs(review.currentTime - video.currentTime) > 0.045) review.currentTime = video.currentTime;
  }

  function follow() {
    if (!movieURL || !trackURL || video.paused || video.seeking || video.ended) return;
    sync(true);
    review.play().catch(error => {
      if (error.name !== 'AbortError' && trackURL) message('配音预览未启动，请暂停后再次播放。', true);
    });
  }

  // Native timeupdate can be 250 ms apart. Drive the overlay on actual decoded
  // frames, including short subtitles; timeupdate remains the no-frame fallback.
  function stopFrames() {
    if (frame != null) video.cancelVideoFrameCallback(frame);
    frame = null;
  }
  function showFrame(_, metadata) {
    frame = null;
    if (!movieURL || video.paused || video.ended) return;
    position(metadata.mediaTime);
    frame = video.requestVideoFrameCallback(showFrame);
  }

  video.onloadedmetadata = () => {
    if (!movieURL) return;
    const at = resumeAt;
    onDuration(video.duration);
    if (at && at < video.duration) video.currentTime = at;
  };
  review.onloadedmetadata = () => {
    if (!trackURL) return;
    if (movieURL) follow();
    else if (resumeAt < review.duration) review.currentTime = resumeAt;
  };
  video.onerror = () => {
    if (movieURL && video.error) message('当前系统无法播放该视频编码。可关闭视频继续字幕配音，或更换兼容的 MP4 / WebM。', true);
  };
  video.onplay = review.onplay = mix;
  video.onplaying = () => {
    stopFrames();
    if (movieURL && video.requestVideoFrameCallback) frame = video.requestVideoFrameCallback(showFrame);
    follow();
  };
  video.onwaiting = video.onpause = video.onended = () => {
    stopFrames();
    if (movieURL) review.pause();
  };
  video.onratechange = () => sync(true);
  video.onseeking = () => {
    if (!movieURL) return;
    review.pause();
    sync(true);
    position(video.currentTime);
  };
  video.onseeked = follow;
  video.ontimeupdate = () => {
    if (!movieURL) return;
    if (!video.seeking && !video.paused && !review.paused) sync();
    if (frame == null) position(video.currentTime);
  };
  review.ontimeupdate = () => { if (trackURL && !movieURL) position(review.currentTime); };
  for (const name of ['original', 'volume']) {
    const slider = get(name);
    slider.oninput = () => {
      const value = slider.valueAsNumber / 100;
      get(name + '-value').textContent = slider.value + '%';
      if (name === 'original') { video.volume = value; video.muted = false; }
      else if (gain) gain.gain.setTargetAtTime(value, context.currentTime, 0.01);
      else review.volume = value;
    };
    slider.oninput();
  }

  return {
    setMovie(next) {
      detach();
      file = next;
      audio = null;
      resumeAt = 0;
      get('title').textContent = file?.name || '也可拖入视频和字幕 · 视频仅本机播放';
      get('close').hidden = !file;
      attach();
    },
    setTrack(blob) {
      release(review, trackURL);
      trackURL = null;
      audio = blob;
      attach();
    },
    seek(seconds) {
      resumeAt = seconds;
      if (movieURL) video.currentTime = seconds;
      else if (trackURL) review.currentTime = seconds;
      position(seconds);
    },
    show(next) {
      visible = next;
      if (visible) attach();
      else detach();
    },
    dispose() {
      visible = false;
      detach();
      file = audio = null;
      context?.close().catch(() => {});
    }
  };
}
