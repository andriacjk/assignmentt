const video = document.getElementById('video');
const canvas = document.getElementById('overlay');
const ctx = canvas.getContext('2d');
const startBtn = document.getElementById('start-btn');
const cameraToggleBtn = document.getElementById('camera-toggle-btn');
const emptyState = document.getElementById('empty-state');
const statusPill = document.getElementById('status-pill');
const gestureDisplay = document.getElementById('gesture-display');
const confidenceText = document.getElementById('confidence');
const clearBtn = document.getElementById('clear-btn');
const savedList = document.getElementById('saved-list');
const signNameInput = document.getElementById('sign-name');
const photoCountSelect = document.getElementById('photo-count');
const saveSignBtn = document.getElementById('save-sign-btn');
const saveStatus = document.getElementById('save-status');

let cameraActive = false;
let recognitionLoopActive = false;
let lastPrediction = '';
let lastConfidence = 0;
let currentFacingMode = 'user';
let activeStream = null;

const storedSigns = JSON.parse(localStorage.getItem('sign-samples') || '[]');
const processingCanvas = document.createElement('canvas');
const processingCtx = processingCanvas.getContext('2d');

function setStatus(message, tone = 'default') {
  statusPill.textContent = message;
  statusPill.style.color = tone === 'accent' ? '#5ee7d7' : tone === 'warning' ? '#fbbf24' : '#f8fbff';
  statusPill.style.background = tone === 'accent' ? 'rgba(94,231,215,0.12)' : tone === 'warning' ? 'rgba(251,191,36,0.14)' : 'rgba(255,255,255,0.08)';
}

function resizeCanvas() {
  canvas.width = video.videoWidth || 640;
  canvas.height = video.videoHeight || 480;
}

function drawGuide() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!canvas.width || !canvas.height) return;

  ctx.save();
  ctx.strokeStyle = '#5ee7d7';
  ctx.setLineDash([8, 6]);
  ctx.lineWidth = 2;

  const insetX = canvas.width * 0.12;
  const insetY = canvas.height * 0.1;
  const boxWidth = canvas.width - insetX * 2;
  const boxHeight = canvas.height - insetY * 2;

  ctx.strokeRect(insetX, insetY, boxWidth, boxHeight);
  ctx.font = '16px Inter, sans-serif';
  ctx.fillStyle = 'rgba(248, 251, 255, 0.8)';
  ctx.fillText('Show a saved sign here', insetX, insetY - 12);
  ctx.restore();
}

function extractFeaturesFromFrame(source, width = 64, height = 48) {
  processingCanvas.width = width;
  processingCanvas.height = height;
  processingCtx.drawImage(source, 0, 0, width, height);

  const { data } = processingCtx.getImageData(0, 0, width, height);
  const features = [];
  const cell = 8;

  for (let y = 0; y < height; y += cell) {
    for (let x = 0; x < width; x += cell) {
      let sum = 0;
      let count = 0;

      for (let py = 0; py < cell && y + py < height; py += 1) {
        for (let px = 0; px < cell && x + px < width; px += 1) {
          const index = ((y + py) * width + (x + px)) * 4;
          const gray = (data[index] + data[index + 1] + data[index + 2]) / 3;
          sum += gray;
          count += 1;
        }
      }

      features.push(sum / (count || 1) / 255);
    }
  }

  return features;
}

function cosineSimilarity(a, b) {
  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  if (!normA || !normB) {
    return 0;
  }

  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function captureFrameToDataUrl(width = 320, height = 240) {
  processingCanvas.width = width;
  processingCanvas.height = height;
  processingCtx.drawImage(video, 0, 0, width, height);
  return processingCanvas.toDataURL('image/png');
}

async function capturePhotoBatch(photoCount) {
  const images = [];

  for (let index = 0; index < photoCount; index += 1) {
    images.push(captureFrameToDataUrl());

    if (index < photoCount - 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 120));
    }
  }

  return images;
}

function renderSavedSigns() {
  if (!storedSigns.length) {
    savedList.innerHTML = '<div class="saved-item">No signs saved yet. Use the training panel above.</div>';
    return;
  }

  savedList.innerHTML = storedSigns
    .slice(-8)
    .reverse()
    .map((entry, index) => `
      <div class="saved-item">
        <div class="saved-thumb-wrap">
          <img class="saved-thumb" src="${entry.imageDataUrl}" alt="${entry.name}" />
        </div>
        <div class="saved-item-info">
          <strong>${entry.name}</strong>
          <div>${entry.photoCount} photos saved</div>
          <div>${entry.timestamp}</div>
        </div>
        <button class="delete-sign-btn secondary-btn" data-index="${storedSigns.length - 1 - index}">Delete</button>
      </div>
    `)
    .join('');
}

async function saveCurrentSign() {
  const name = signNameInput.value.trim();
  const photoCount = Number(photoCountSelect.value || 1);

  if (!name) {
    saveStatus.textContent = 'Enter a name for the sign first.';
    return;
  }

  if (!cameraActive || !video.videoWidth) {
    saveStatus.textContent = 'Start the camera before saving a sample.';
    return;
  }

  saveStatus.textContent = `Saving ${photoCount} photos for “${name}”...`;
  const images = await capturePhotoBatch(photoCount);
  const features = extractFeaturesFromFrame(video);
  const entry = {
    name,
    photoCount,
    images,
    features,
    imageDataUrl: images[0],
    timestamp: new Date().toLocaleString(),
  };

  storedSigns.push(entry);
  localStorage.setItem('sign-samples', JSON.stringify(storedSigns));
  renderSavedSigns();
  signNameInput.value = '';
  photoCountSelect.value = '1';
  saveStatus.textContent = `Saved “${name}” with ${photoCount} photos.`;
  setStatus(`Saved ${name} (${photoCount} photos)`, 'accent');
}

function classifyFrame() {
  if (!cameraActive || !video.videoWidth || !storedSigns.length) {
    if (!storedSigns.length) {
      gestureDisplay.textContent = 'Waiting for a sample';
      confidenceText.textContent = 'Confidence: no sign saved yet';
    }
    return;
  }

  const currentFeatures = extractFeaturesFromFrame(video);
  let bestMatch = null;

  storedSigns.forEach((entry) => {
    const similarity = cosineSimilarity(entry.features, currentFeatures);
    if (!bestMatch || similarity > bestMatch.similarity) {
      bestMatch = { similarity, entry };
    }
  });

  const confidence = Math.round(Math.max(0, Math.min(1, bestMatch.similarity)) * 100);

  if (bestMatch && bestMatch.similarity > 0.78) {
    if (bestMatch.entry.name !== lastPrediction || confidence !== lastConfidence) {
      lastPrediction = bestMatch.entry.name;
      lastConfidence = confidence;
      gestureDisplay.textContent = bestMatch.entry.name;
      confidenceText.textContent = `Confidence: ${confidence}%`;
      setStatus(`Recognized ${bestMatch.entry.name}`, 'accent');
    }
  } else {
    if (lastPrediction !== 'Unknown sign' || confidence !== lastConfidence) {
      lastPrediction = 'Unknown sign';
      lastConfidence = confidence;
      gestureDisplay.textContent = 'Unknown sign';
      confidenceText.textContent = 'Confidence: not confident enough';
      setStatus('Move the sign into the frame', 'warning');
    }
  }
}

function startRecognitionLoop() {
  if (recognitionLoopActive) return;

  recognitionLoopActive = true;
  const tick = () => {
    if (cameraActive) {
      drawGuide();
      classifyFrame();
      window.requestAnimationFrame(tick);
    } else {
      recognitionLoopActive = false;
    }
  };

  window.requestAnimationFrame(tick);
}

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus('This browser does not support camera access.', 'warning');
    return;
  }

  const isSecureContext = window.isSecureContext || window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  if (!isSecureContext) {
    setStatus('Open the page via http://localhost or https:// for camera access.', 'warning');
    return;
  }

  try {
    if (activeStream) {
      activeStream.getTracks().forEach((track) => track.stop());
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: currentFacingMode },
      audio: false,
    });

    activeStream = stream;
    video.srcObject = stream;
    emptyState.style.display = 'none';
    cameraActive = true;
    setStatus('Camera active', 'accent');
    startBtn.textContent = 'Camera running';
    startBtn.disabled = true;
    cameraToggleBtn.disabled = false;
    saveStatus.textContent = 'Camera is ready. Save a sign once the pose is clear.';
    resizeCanvas();
    startRecognitionLoop();
  } catch (error) {
    console.error(error);
    setStatus('Camera access denied or blocked. Allow camera permission and try again.', 'warning');
  }
}

function toggleCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus('This browser does not support camera switching.', 'warning');
    return;
  }

  currentFacingMode = currentFacingMode === 'user' ? 'environment' : 'user';
  cameraToggleBtn.textContent = currentFacingMode === 'user' ? 'Switch to Back Camera' : 'Switch to Front Camera';
  startCamera();
}

function deleteSavedSign(index) {
  if (index < 0 || index >= storedSigns.length) return;

  storedSigns.splice(index, 1);
  localStorage.setItem('sign-samples', JSON.stringify(storedSigns));
  renderSavedSigns();
  saveStatus.textContent = 'Deleted the selected sign sample.';
}

renderSavedSigns();
startBtn.addEventListener('click', startCamera);
cameraToggleBtn.addEventListener('click', toggleCamera);
saveSignBtn.addEventListener('click', saveCurrentSign);
signNameInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    saveCurrentSign();
  }
});

photoCountSelect.addEventListener('change', () => {
  saveStatus.textContent = `Will save ${photoCountSelect.value} photos on the next capture.`;
});

clearBtn.addEventListener('click', () => {
  storedSigns.length = 0;
  localStorage.removeItem('sign-samples');
  renderSavedSigns();
  gestureDisplay.textContent = 'Waiting for a sample';
  confidenceText.textContent = 'Confidence: no sign saved yet';
  saveStatus.textContent = 'Saved signs were cleared.';
});

savedList.addEventListener('click', (event) => {
  const deleteButton = event.target.closest('.delete-sign-btn');
  if (!deleteButton) return;

  const index = Number(deleteButton.dataset.index);
  deleteSavedSign(index);
});

video.addEventListener('loadedmetadata', resizeCanvas);
window.addEventListener('resize', resizeCanvas);
