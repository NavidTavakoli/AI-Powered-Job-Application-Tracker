// popup.js

let currentJob = null;
let currentResult = null;
let currentSavedAppId = null; // ID of saved application, needed for tailoring
let currentTailorKey = null;  // KV key returned from /tailor endpoint
let userSources = [];

// ── INIT ──
document.addEventListener('DOMContentLoaded', async () => {
  loadSettings();
  updateStatusRight();

  chrome.storage.local.get(['userSources'], (data) => {
    if (data.userSources && data.userSources.length > 0) {
      userSources = data.userSources;
    } else {
      userSources = ['linkedin_apply', 'linkedin_easy', 'indeed', 'glassdoor', 'other'];
      chrome.storage.local.set({ userSources });
    }
  });

  document.getElementById('settings-btn').addEventListener('click', toggleSettings);
  document.getElementById('save-btn').addEventListener('click', saveSettings);
  document.getElementById('analyze-btn').addEventListener('click', analyzeJob);
  document.getElementById('reextract-btn').addEventListener('click', reExtract);

  const cached = await getCachedResult();
  if (cached) {
    currentJob    = cached.job;
    currentResult = cached.result;
    currentSavedAppId = cached.savedAppId || null;
    renderJobInfo(cached.job);
    renderResult(cached.result);
    document.getElementById('analyze-btn').disabled = false;
    setStatus('showing cached result');
  } else {
    await extractFromPage();
  }
});

function toggleSettings() { document.getElementById('settings-panel').classList.toggle('open'); }

function loadSettings() {
  chrome.storage.local.get(['workerUrl', 'dashPass'], (data) => {
    if (data.workerUrl) document.getElementById('worker-url').value = data.workerUrl;
    if (data.dashPass)  document.getElementById('dash-pass').value  = data.dashPass;
    if (!data.workerUrl) document.getElementById('settings-panel').classList.add('open');
  });
}

function saveSettings() {
  const workerUrl = document.getElementById('worker-url').value.trim();
  const dashPass  = document.getElementById('dash-pass').value.trim();
  chrome.storage.local.set({ workerUrl, dashPass }, () => {
    document.getElementById('settings-panel').classList.remove('open');
    setStatus('settings saved ✓');
    updateStatusRight();
  });
}

async function getCachedResult() {
  return new Promise(resolve => {
    chrome.storage.local.get(['cachedJob', 'cachedResult', 'cacheUrl', 'cacheTimestamp', 'cachedSavedAppId'], (data) => {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const currentUrl = tabs[0]?.url || '';
        const thirtyMinutes = 30 * 60 * 1000;
        const isExpired = data.cacheTimestamp && (Date.now() - data.cacheTimestamp > thirtyMinutes);
        if (data.cachedResult && data.cacheUrl === currentUrl && !isExpired) {
          resolve({ job: data.cachedJob, result: data.cachedResult, savedAppId: data.cachedSavedAppId });
        } else {
          resolve(null);
        }
      });
    });
  });
}

async function setCachedResult(job, result, savedAppId = null, tailorResults = null) {
  return new Promise(resolve => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const currentUrl = tabs[0]?.url || '';
      chrome.storage.local.set({
        cachedJob: job,
        cachedResult: result,
        cacheUrl: currentUrl,
        cacheTimestamp: Date.now(),
        cachedSavedAppId: savedAppId,
        cachedTailorResults: tailorResults // cache tailor results
      }, () => {
        console.log("Cache fully updated");
        resolve();
      });
    });
  });
}

function clearCache() {
  chrome.storage.local.remove(['cachedJob', 'cachedResult', 'cacheUrl', 'cacheTimestamp', 'cachedSavedAppId']);
}

async function extractFromPage() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    document.getElementById('page-url').textContent = new URL(tab.url).hostname;
    const response = await chrome.tabs.sendMessage(tab.id, { action: 'extractJob' });
    if (response) {
      currentJob = response;
      renderJobInfo(response);
      document.getElementById('analyze-btn').disabled = !response.jobText;
    } else {
      showJobEmpty('Could not connect to page. Refresh and try again.');
    }
  } catch (e) {
    showJobEmpty('Navigate to a job posting first');
  }
}

function reExtract() {
  clearCache();
  currentJob = null;
  currentResult = null;
  currentSavedAppId = null;
  currentTailorKey = null;
  document.getElementById('result').style.display = 'none';
  document.getElementById('error-box').style.display = 'none';
  document.getElementById('analyze-btn').disabled = true;
  showJobEmpty('// extracting...');
  extractFromPage();
}

function renderJobInfo(job) {
  const charCount = job.jobText ? job.jobText.length : 0;
  const preview = job.jobText ? job.jobText.substring(0, 150).replace(/\n/g, ' ') + '...' : '[ No description found ]';

  document.getElementById('job-info').innerHTML = `
    <div class="field" style="margin-bottom:8px;">
      <label>Position</label>
      <input type="text" id="edit-position" value="${esc(job.position || '')}"
             style="background:var(--bg2);border:1px solid var(--border);color:var(--text);padding:4px 8px;font-size:14px;font-weight:600;width:100%;">
    </div>
    <div class="field" style="margin-bottom:12px;">
      <label>Company</label>
      <input type="text" id="edit-company" value="${esc(job.company || '')}"
             style="background:var(--bg2);border:1px solid var(--border);color:var(--text2);padding:4px 8px;font-size:12px;width:100%;">
    </div>
    <div style="margin-top:12px;background:var(--bg2);border:1px dashed var(--border);padding:10px;">
      <div style="font-family:var(--mono);font-size:9px;color:${charCount > 0 ? 'var(--accent)' : 'var(--red)'};margin-bottom:6px;text-transform:uppercase;">
        // Extracted Preview (${charCount} chars)
      </div>
      <div style="font-size:11px;color:var(--text2);line-height:1.5;">${esc(preview)}</div>
    </div>
    <div style="margin-top:8px;background:rgba(77,159,255,0.1);border-left:2px solid var(--blue);padding:8px;font-family:var(--mono);font-size:10px;color:var(--text);line-height:1.4;">
      💡 <b>Tip:</b> You can edit position/company above before analyzing.
    </div>
  `;
}

function showJobEmpty(msg) {
  document.getElementById('job-info').innerHTML = `<div class="job-empty">${msg}</div>`;
}

function formatSourceLabel(s) {
  const map = { linkedin_apply:'LinkedIn (Regular)', linkedin_easy:'LinkedIn (Easy Apply)', indeed:'Indeed', glassdoor:'Glassdoor', infojobs:'InfoJobs', jobrapido:'Jobrapido', monster:'Monster', subito:'Subito', wttj:'Welcome to the Jungle', talent_io:'Talent.io', adzuna:'Adzuna', other:'Other / Unknown' };
  if (map[s]) return map[s];
  return s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
}

function generateDropdownHtml() {
  return userSources.map(s => `<option value="${s}">${formatSourceLabel(s)}</option>`).join('');
}

// ── ANALYZE ──
async function analyzeJob() {
  const settings = await getSettings();
  const editedPosition = document.getElementById('edit-position')?.value.trim();
  const editedCompany  = document.getElementById('edit-company')?.value.trim();

  if (!settings.workerUrl || !settings.dashPass) {
    return showError('Worker URL or password not set in settings.');
  }
  if (!currentJob?.jobText) {
    return showError('No job description found. Try re-extracting.');
  }

  currentJob.position = editedPosition || currentJob.position;
  currentJob.company  = editedCompany  || currentJob.company;

  document.getElementById('error-box').style.display = 'none';
  showLoading('analyzing with gemini...');

  try {
    // get the value selected in the profile dropdown
    const selectedProfile = document.getElementById('profile-select')?.value || null;

    const response = await fetch(`${settings.workerUrl}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${settings.dashPass}` },
      body: JSON.stringify({ 
        jobText: currentJob.jobText, 
        position: currentJob.position, 
        company: currentJob.company, 
        url: currentJob.url,
        profileKey: selectedProfile // send to worker
      })
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || `Server error: ${response.status}`);
    }

    const result = await response.json();
    currentResult = result;

    if (result.job_title || result.company_name) {
      currentJob.position = result.job_title || currentJob.position;
      currentJob.company  = result.company_name || currentJob.company;
      renderJobInfo(currentJob);
    }

    await setCachedResult(currentJob, result);
    hideLoading();
    renderResult(result);
    setStatus('analysis complete ✓');

  } catch (e) {
    hideLoading();
    showError(`Error: ${e.message}`);
  }
}

// ── RENDER RESULT ──
function renderResult(r) {
  if (!r) return;
  const score = r.match_score_overall;
  const scoreClass = score >= 75 ? 'hi' : score >= 55 ? 'mi' : 'lo';
  const verdictClass = r.recommendation?.includes('confidence') ? 'confident' : r.recommendation?.includes('manage') ? 'manage' : r.recommendation?.includes('stretch') ? 'stretch' : 'dont';
  const verdictIcon = r.recommendation?.includes('confidence') ? '✅' : r.recommendation?.includes('manage') ? '🟡' : r.recommendation?.includes('stretch') ? '🟠' : '🔴';

  const el = document.getElementById('result');
  el.innerHTML = `
    ${r.is_duplicate ? `
      <div style="margin-bottom:15px;background:rgba(255,209,102,.15);border:1px solid var(--yellow);padding:12px;font-family:var(--mono);font-size:11px;color:var(--yellow);line-height:1.5;">
        ⚠️ <b>DUPLICATE ALERT:</b> You already applied on <b>${r.prev_applied_at ? r.prev_applied_at.slice(0,10) : 'a previous date'}</b>.<br>
        Status: <b style="color:var(--text)">${(r.prev_status||'').toUpperCase().replace(/_/g,' ')}</b>.
      </div>
    ` : ''}

    <div class="score-box">
      <div><div class="score-label">overall match</div><div class="score-big ${scoreClass}">${score}%</div></div>
      <div class="sub-scores">
        <div class="sub-score"><span class="sub-score-label">technical</span><span class="sub-score-val" style="color:${scoreColor(r.match_score_technical)}">${r.match_score_technical}%</span></div>
        <div class="sub-score"><span class="sub-score-label">experience</span><span class="sub-score-val" style="color:${scoreColor(r.match_score_experience)}">${r.match_score_experience}%</span></div>
        <div class="sub-score"><span class="sub-score-label">domain</span><span class="sub-score-val" style="color:${scoreColor(r.match_score_domain)}">${r.match_score_domain}%</span></div>
      </div>
    </div>

    <div class="verdict ${verdictClass}">${verdictIcon} ${r.recommendation}</div>
    <div style="font-size:12px;color:var(--text2);margin-bottom:10px;line-height:1.5">${esc(r.recommendation_reasoning)}</div>

    <div class="section"><div class="section-title">// job overview</div><div class="section-content">${esc(r.job_overview)}</div></div>
    <div class="section"><div class="section-title">// strong matches</div><div class="section-content">${esc(r.strong_matches)}</div></div>
    <div class="section"><div class="section-title">// gaps</div><div class="section-content">${esc(r.gaps)}</div></div>
    <div class="section"><div class="section-title">// tips before applying</div><div class="section-content">${esc(r.tips)}</div></div>
    <div class="section">
      <div class="section-title">// cover letter</div>
      <div class="cover-letter-box" id="cover-letter-text">${esc(r.cover_letter)}</div>
      <button class="copy-btn" id="copy-cl-btn">copy cover letter →</button>
    </div>

    <div class="field" style="margin-top:12px;margin-bottom:0;">
      <div style="display:flex;justify-content:space-between;align-items:end;">
        <label style="color:var(--accent);">// Job Source</label>
        <span id="manage-sources-btn" style="color:var(--text3);font-size:10px;cursor:pointer;font-family:var(--mono);transition:color .2s;">⚙️ manage list</span>
      </div>
      <select id="source-select" style="background:var(--bg1);border:1px solid var(--border);color:var(--text);padding:8px;font-family:var(--mono);font-size:11px;width:100%;margin-top:4px;outline:none;cursor:pointer;">
        ${generateDropdownHtml()}
        <option value="_custom_" style="color:var(--accent);font-weight:bold;">+ Add custom source...</option>
      </select>
      <input type="text" id="custom-source-input" placeholder="Enter source name..."
        style="display:none;background:var(--bg2);border:1px solid var(--border);color:var(--text);padding:8px;font-family:var(--mono);font-size:11px;width:100%;margin-top:6px;outline:none;box-sizing:border-box;">
      <div id="ms-panel" style="display:none;background:var(--bg2);border:1px dashed var(--border);padding:8px;margin-top:8px;font-family:var(--mono);font-size:11px;">
        <div style="color:var(--text2);margin-bottom:6px;">Your Custom List:</div>
        <div id="ms-list" style="max-height:100px;overflow-y:auto;margin-bottom:8px;"></div>
        <div style="display:flex;gap:4px;">
          <input type="text" id="ms-new-input" placeholder="e.g. email, referral..." style="flex:1;background:var(--bg1);border:1px solid var(--border);color:var(--text);padding:4px 6px;font-size:11px;outline:none;">
          <button id="ms-add-btn" style="background:var(--accent);color:var(--bg);border:none;padding:4px 10px;cursor:pointer;font-weight:bold;">ADD</button>
        </div>
      </div>
    </div>

    <div class="save-row" id="save-row-container">
      <button class="btn btn-primary" id="save-app-btn" style="flex:2">✅ save & apply</button>
      <button class="btn btn-ghost" id="dismiss-btn" style="flex:1">❌ skip</button>
    </div>
    
    <label id="cl-checkbox-label" style="display:flex;align-items:center;gap:8px;margin-top:8px;font-family:var(--mono);font-size:10px;color:var(--text3);cursor:pointer">
      <input type="checkbox" id="include-cl" style="accent-color:var(--accent)">save cover letter too
    </label>
    
    <div class="save-confirm" id="save-confirm" style="display:none;">saved to job tracker ✓</div>

    <div id="tailor-section" style="display:none; margin-top:12px; padding-top:12px; border-top:1px dashed var(--border);">
      <button class="btn btn-ghost" id="btn-tailor" style="width:100%; border-color:var(--accent); color:var(--accent);">📄 Tailor Resume for this Job</button>
      
      <div id="tailor-loading" style="display:none; font-family:var(--mono); font-size:10px; color:var(--accent); text-align:center; padding:10px;">
        <div class="spinner" style="margin: 0 auto 6px auto;"></div>
        Generating tailoring suggestions...
      </div>
      
      <div id="tailor-results" style="display:none; font-size:11px; color:var(--text2);"></div>
    </div>
  `;

  el.style.display = 'block';

  // --- persistence logic ---
  // if the job was already saved:
  // --- persistence logic ---
  if (currentSavedAppId) {
    document.getElementById('save-row-container').style.display = 'none';
    document.getElementById('cl-checkbox-label').style.display = 'none';
    document.getElementById('save-confirm').style.display = 'block';
    
    const tailorSec = document.getElementById('tailor-section');
    const selectedProfile = document.getElementById('profile-select')?.value; // get selected profile
    
    if (tailorSec) {
      if (selectedProfile === 'system_prompt_data') {
        tailorSec.style.display = 'block';
        
        chrome.storage.local.get(['cachedTailorResults'], (data) => {
          if (data.cachedTailorResults) {
            document.getElementById('btn-tailor').style.display = 'none';
            renderTailoringResults(data.cachedTailorResults, null, currentSavedAppId, null, null);
          } else {
            document.getElementById('btn-tailor').onclick = async () => {
              const settings = await getSettings();
              const loginRes = await fetch(`${settings.workerUrl}/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: settings.dashPass })
              });
              const loginData = await loginRes.json();
              runTailoring(currentSavedAppId, loginData.token, settings.workerUrl);
            };
          }
        });
      } else {
        tailorSec.style.display = 'none'; // hide the tailor section completely
      }
    }
  }

  // attach button event listeners
  document.getElementById('copy-cl-btn').addEventListener('click', copyCoverLetter);
  document.getElementById('save-app-btn').addEventListener('click', saveApplication);
  document.getElementById('dismiss-btn').addEventListener('click', dismissResult);

  // sources dropdown logic (unchanged)
  const selEl = document.getElementById('source-select');
  const customInput = document.getElementById('custom-source-input');
  const msPanel = document.getElementById('ms-panel');

  if (currentJob?.source) {
    const options = Array.from(selEl.options).map(o => o.value);
    if (!options.includes(currentJob.source) && currentJob.source !== 'other') {
      const newOpt = document.createElement('option');
      newOpt.value = currentJob.source;
      newOpt.textContent = formatSourceLabel(currentJob.source);
      selEl.insertBefore(newOpt, selEl.firstChild);
    }
    selEl.value = currentJob.source;
  }

  selEl.addEventListener('change', (e) => {
    customInput.style.display = e.target.value === '_custom_' ? 'block' : 'none';
    if (e.target.value === '_custom_') customInput.focus();
  });

  document.getElementById('manage-sources-btn').addEventListener('click', () => {
    msPanel.style.display = msPanel.style.display === 'none' ? 'block' : 'none';
    renderMSList();
  });

  document.getElementById('ms-add-btn').addEventListener('click', () => {
    const val = document.getElementById('ms-new-input').value.trim().toLowerCase().replace(/\s+/g, '_');
    if (val && !userSources.includes(val)) {
      userSources.push(val);
      chrome.storage.local.set({ userSources });
      const curr = selEl.value;
      selEl.innerHTML = generateDropdownHtml() + `<option value="_custom_" style="color:var(--accent);font-weight:bold;">+ Add custom source...</option>`;
      selEl.value = curr;
      renderMSList();
      document.getElementById('ms-new-input').value = '';
    }
  });

  function renderMSList() {
    document.getElementById('ms-list').innerHTML = userSources.map((s, idx) => `
      <div style="display:flex;justify-content:space-between;margin-bottom:4px;border-bottom:1px solid var(--border);padding-bottom:2px;">
        <span style="color:var(--text)">${formatSourceLabel(s)}</span>
        <span style="color:var(--red);cursor:pointer;" data-idx="${idx}" class="ms-del-btn">✕</span>
      </div>
    `).join('');
    document.querySelectorAll('.ms-del-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        userSources.splice(parseInt(e.target.getAttribute('data-idx')), 1);
        chrome.storage.local.set({ userSources });
        const curr = selEl.value;
        selEl.innerHTML = generateDropdownHtml() + `<option value="_custom_" style="color:var(--accent);font-weight:bold;">+ Add custom source...</option>`;
        if (Array.from(selEl.options).some(o => o.value === curr)) selEl.value = curr;
        renderMSList();
      });
    });
  }
}


// ── SAVE APPLICATION (UPDATED & FULL RICH NOTES) ──
async function saveApplication() {
  const settings = await getSettings();
  if (!settings.workerUrl || !settings.dashPass) return showError('Worker URL or password not set.');

  try {
    const loginRes = await fetch(`${settings.workerUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: settings.dashPass })
    });
    const loginData = await loginRes.json();
    if (!loginRes.ok) throw new Error(loginData.error);

    const token = loginData.token;
    const r = currentResult;
    const j = currentJob;
    const includeCL = document.getElementById('include-cl')?.checked;

    // build a rich structured note from all Gemini analysis fields
    const richNotes = `📊 BREAKDOWN SCORES:
• Technical Match: ${r.match_score_technical}%
• Experience Match: ${r.match_score_experience}%
• Domain Match: ${r.match_score_domain}%

🎯 VERDICT:
${r.recommendation}

🧠 REASONING:
${r.recommendation_reasoning}

🔍 JOB OVERVIEW:
${r.job_overview}

✅ STRONG MATCHES:
${r.strong_matches}

❌ GAPS & WEAKNESSES:
${r.gaps}

💡 TIPS BEFORE APPLYING:
${r.tips}`;

    const saveRes = await fetch(`${settings.workerUrl}/applications`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({
        position: r.job_title || j.position,
        company: r.company_name || j.company,
        source: document.getElementById('source-select')?.value || 'other',
        link: j.url,
        job_description: j.jobText,
        applied_at: new Date().toISOString().slice(0, 10),
        match_score: r.match_score_overall,
        cover_letter: includeCL ? r.cover_letter : null,
        current_status: 'applied',
        notes: richNotes // 👈 send the complete note to the database
      })
    });

    const resData = await saveRes.json();
    if (!saveRes.ok) throw new Error(resData.error);
    
    currentSavedAppId = resData.id;
    await setCachedResult(currentJob, currentResult, currentSavedAppId);

    document.querySelector('.save-row').style.display = 'none';
    document.getElementById('save-confirm').style.display = 'block';
    
    const tailorSec = document.getElementById('tailor-section');
    const selectedProfile = document.getElementById('profile-select')?.value; // get selected profile
    
    if (tailorSec) {
      // show the tailor button only when the profile is set to data
      if (selectedProfile === 'system_prompt_data') {
        tailorSec.style.display = 'block';
        document.getElementById('btn-tailor').onclick = () => runTailoring(currentSavedAppId, token, settings.workerUrl);
      } else {
        tailorSec.style.display = 'none';
      }
    }

    setStatus('saved to tracker ✓');

  } catch (e) {
    showError(`Save failed: ${e.message}`);
  }
}



async function runTailoring(appId, token, workerUrl) {
  // 1. manage loading state
  const btnTailor = document.getElementById('btn-tailor');
  const loadingDiv = document.getElementById('tailor-loading');
  const resultsDiv = document.getElementById('tailor-results');

  if (btnTailor) btnTailor.style.display = 'none';
  if (loadingDiv) loadingDiv.style.display = 'block';
  if (resultsDiv) resultsDiv.style.display = 'none';

  try {
    // 2. send request to worker
    const res = await fetch(`${workerUrl}/applications/${appId}/tailor`, {
      method: 'POST',
      headers: { 
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'error fetching data from server');

    // 3. cache results locally for persistence
    // save results alongside job info and ID
    await setCachedResult(currentJob, currentResult, appId, data.suggestions);
    
    // update local variable for immediate use
    currentTailorResults = data.suggestions;

    // 4. render results on the page
    renderTailoringResults(data.suggestions, data.tailor_key, appId, token, workerUrl);

  } catch (e) {
    console.error("Tailoring Error:", e);
    showError(`Tailoring failed: ${e.message}`);
    if (btnTailor) btnTailor.style.display = 'block';
  } finally {
    if (loadingDiv) loadingDiv.style.display = 'none';
  }
}

/**
 * helper to render tailoring results (separated for cache-load reuse)
 */
function renderTailoringResults(suggestions, tailorKey, appId, token, workerUrl) {
  const resultsDiv = document.getElementById('tailor-results');
  if (!resultsDiv) return;

  resultsDiv.style.display = 'block';
  
  let html = `
    <div style="margin-top:15px; border-top:1px solid var(--border); pt-12">
      <div style="color:var(--accent); font-weight:bold; margin-bottom:10px; font-family:var(--mono); font-size:11px;">
        ✨ TAILORING SUGGESTIONS
      </div>
  `;

  suggestions.slice(0, 3).forEach((s, i) => {
    html += `
      <div style="background:var(--bg2); padding:10px; margin-bottom:8px; border-left:2px solid var(--accent); font-size:11px;">
        <div style="color:var(--text); font-weight:600; margin-bottom:4px;">${i + 1}. ${esc(s.target)}</div>
        <div style="color:var(--accent2); margin-bottom:4px;">Suggested: ${esc(s.suggested)}</div>
        <div style="font-size:10px; color:var(--text3); font-style:italic;">Why: ${esc(s.reason)}</div>
      </div>
    `;
  });

  // if tailor key exists (freshly from server), show the confirm button
  if (tailorKey) {
    html += `<button class="btn btn-primary" id="btn-tailor-confirm" style="width:100%; margin-top:10px;">✅ Apply to Resume</button>`;
  } else {
    html += `<div style="color:var(--text3); font-size:10px; text-align:center; padding:5px;">(Already saved to database)</div>`;
  }

  html += `</div>`;
  resultsDiv.innerHTML = html;

  // manage the final confirm button
  const confirmBtn = document.getElementById('btn-tailor-confirm');
  if (confirmBtn) {
    confirmBtn.onclick = async () => {
      confirmBtn.disabled = true;
      confirmBtn.textContent = "Saving...";
      
      try {
        const confRes = await fetch(`${workerUrl}/applications/${appId}/tailor/confirm`, {
          method: 'POST',
          headers: { 
            'Content-Type': 'application/json', 
            'Authorization': `Bearer ${token}` 
          },
          body: JSON.stringify({ tailor_key: tailorKey })
        });
        
        if (!confRes.ok) throw new Error('Failed to confirm');
        
        resultsDiv.innerHTML = `<div style="color:var(--accent); text-align:center; padding:10px; border:1px solid var(--accent); background:rgba(0, 212, 170, 0.1); font-family:var(--mono); font-size:11px; margin-top:10px;">✓ Resume Tailored Successfully!</div>`;
        
        // after final confirm, update cache without the apply button
        await setCachedResult(currentJob, currentResult, appId, suggestions); 
      } catch (e) {
        showError("Confirm failed: " + e.message);
        confirmBtn.disabled = false;
        confirmBtn.textContent = "✅ Apply to Resume";
      }
    };
  }
}


// ── UTILITIES ──
function dismissResult() { clearCache(); document.getElementById('result').style.display = 'none'; setStatus('skipped'); }
function copyCoverLetter() { navigator.clipboard.writeText(currentResult?.cover_letter || '').then(() => setStatus('cover letter copied ✓')); }
function esc(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function scoreColor(s) { return s>=75?'var(--accent)':s>=55?'var(--yellow)':'var(--red)'; }
function showLoading(msg) { document.getElementById('loading').style.display='flex'; document.getElementById('loading-text').textContent=msg; document.getElementById('result').style.display='none'; document.getElementById('error-box').style.display='none'; document.getElementById('analyze-btn').disabled=true; }
function hideLoading() { document.getElementById('loading').style.display='none'; document.getElementById('analyze-btn').disabled=false; }
function showError(msg) { document.getElementById('error-box').textContent=msg; document.getElementById('error-box').style.display='block'; setStatus('error'); }
function setStatus(msg) { document.getElementById('status-left').textContent=msg; }
function updateStatusRight() { chrome.storage.local.get(['workerUrl'], (d) => { document.getElementById('status-right').textContent=d.workerUrl?'✓ connected':'⚠ configure worker url'; }); }
function getSettings() { return new Promise(resolve => chrome.storage.local.get(['workerUrl', 'dashPass'], resolve)); }