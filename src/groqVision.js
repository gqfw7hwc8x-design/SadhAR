// ─── GROQ VISION — Injury Analysis via Camera ────────────────
const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODEL = 'meta-llama/llama-4-scout-17b-16e-instruct';
const DEFAULT_API_KEY = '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';

const SYSTEM_PROMPT = `You are an emergency medical AI assistant for the SadhAR augmented reality training app. When shown an image, analyze it for any visible injuries, wounds, medical conditions, or emergency situations.

IMPORTANT RULES:
- If you can clearly see an injury, wound, burn, bleeding, swelling, bruise, fracture, or any medical condition: identify it and provide first-aid remedy steps.
- If you see a person but NO visible injury: respond with INJURY set to "No visible injury detected", SEVERITY set to "NONE", and provide general health advice.
- If the image shows no person at all (e.g. a wall, desk, floor): respond with INJURY set to "No injury — no person visible", SEVERITY set to "NONE".

Respond in EXACTLY this format:

INJURY: [Name of injury or "No visible injury detected"]
SEVERITY: [CRITICAL / URGENT / MODERATE / MINOR / NONE]
DESCRIPTION: [Brief 1-2 sentence description of what you observe]
REMEDY:
1. [First aid step 1]
2. [First aid step 2]
3. [First aid step 3]
4. [First aid step 4]
5. [First aid step 5]
WARNING: [Any critical warnings or when to call emergency services]

Be concise, medically accurate, and practical.`;

// ─── API KEY MANAGEMENT ──────────────────────────────────────
export function getApiKey() {
  return localStorage.getItem('sadhar_groq_key') || DEFAULT_API_KEY;
}

export function saveApiKey(key) {
  localStorage.setItem('sadhar_groq_key', key);
}

// ─── FRAME CAPTURE ───────────────────────────────────────────
// Captures a single frame from a <video> element as a base64 JPEG.
// Resizes to fit within maxDim to stay under Groq's 4MB base64 limit.
export function captureFrame(videoEl, maxDim = 1024) {
  const canvas = document.createElement('canvas');
  const vw = videoEl.videoWidth || videoEl.width;
  const vh = videoEl.videoHeight || videoEl.height;

  if (!vw || !vh) throw new Error('Video not ready');

  // Scale down if needed
  let w = vw, h = vh;
  if (w > maxDim || h > maxDim) {
    const ratio = Math.min(maxDim / w, maxDim / h);
    w = Math.round(w * ratio);
    h = Math.round(h * ratio);
  }

  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(videoEl, 0, 0, w, h);

  // Return base64 without the data URI prefix (we'll add it in the API call)
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  return dataUrl; // full data:image/jpeg;base64,... string
}

// ─── GROQ VISION API CALL ────────────────────────────────────
export async function analyzeInjury(base64ImageDataUrl, apiKey) {
  const response = await fetch(GROQ_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [
        {
          role: 'system',
          content: SYSTEM_PROMPT,
        },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Analyze this image for any visible injuries, wounds, or medical emergencies. If there is an injury, identify it and provide the remedy. If nothing is injured, say so clearly.',
            },
            {
              type: 'image_url',
              image_url: {
                url: base64ImageDataUrl,
              },
            },
          ],
        },
      ],
      temperature: 0.3,
      max_completion_tokens: 1024,
      top_p: 1,
      stream: false,
    }),
  });

  if (!response.ok) {
    const errBody = await response.text();
    throw new Error(`Groq API error ${response.status}: ${errBody}`);
  }

  const data = await response.json();
  const rawText = data.choices?.[0]?.message?.content || '';
  return parseAnalysis(rawText);
}

// ─── PARSE STRUCTURED RESPONSE ───────────────────────────────
function parseAnalysis(text) {
  const result = {
    raw: text,
    injury: '',
    severity: '',
    description: '',
    remedySteps: [],
    warning: '',
  };

  // Extract fields
  const injuryMatch = text.match(/INJURY:\s*(.+)/i);
  if (injuryMatch) result.injury = injuryMatch[1].trim();

  const sevMatch = text.match(/SEVERITY:\s*(.+)/i);
  if (sevMatch) result.severity = sevMatch[1].trim();

  const descMatch = text.match(/DESCRIPTION:\s*(.+)/i);
  if (descMatch) result.description = descMatch[1].trim();

  const warningMatch = text.match(/WARNING:\s*(.+)/i);
  if (warningMatch) result.warning = warningMatch[1].trim();

  // Extract numbered steps
  const stepsMatch = text.match(/REMEDY:\s*\n([\s\S]*?)(?=\nWARNING:|$)/i);
  if (stepsMatch) {
    result.remedySteps = stepsMatch[1]
      .split('\n')
      .map(l => l.replace(/^\d+\.\s*/, '').trim())
      .filter(l => l.length > 0);
  }

  // Fallback: if parsing failed, use the raw text
  if (!result.injury && !result.description) {
    result.injury = 'Analysis Complete';
    result.description = text.substring(0, 200);
  }

  return result;
}

// ─── NARRATE ANALYSIS ────────────────────────────────────────
let analysisUtterance = null;

export function narrateAnalysis(analysis) {
  stopAnalysisNarration();
  if (!('speechSynthesis' in window)) return;

  const parts = [];
  if (analysis.injury) parts.push(`Injury identified: ${analysis.injury}.`);
  if (analysis.severity) parts.push(`Severity level: ${analysis.severity}.`);
  if (analysis.description) parts.push(analysis.description);
  if (analysis.remedySteps.length > 0) {
    parts.push('Recommended first aid steps:');
    analysis.remedySteps.forEach((step, i) => {
      parts.push(`Step ${i + 1}: ${step}`);
    });
  }
  if (analysis.warning) parts.push(`Warning: ${analysis.warning}`);

  const fullText = parts.join(' ');
  analysisUtterance = new SpeechSynthesisUtterance(fullText);
  analysisUtterance.rate = 0.9;
  analysisUtterance.onend = () => { analysisUtterance = null; };
  analysisUtterance.onerror = () => { analysisUtterance = null; };
  speechSynthesis.speak(analysisUtterance);
}

export function stopAnalysisNarration() {
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  analysisUtterance = null;
}
