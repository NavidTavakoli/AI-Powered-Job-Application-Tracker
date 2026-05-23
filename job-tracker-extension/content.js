// content.js — extract job listing info from the page

function extractJobInfo() {
  const url = window.location.href;
  const title = document.title;

  let jobText = '';
  let company = '';
  let position = '';

  // 1. Check whether the user manually highlighted text with the mouse
  const userSelection = window.getSelection().toString().trim();
  let isManual = false;
  
  if (userSelection.length > 20) { 
    jobText = userSelection;
    isManual = true;
  }

  // ── LinkedIn ──
  if (url.includes('linkedin.com')) {
    position = document.querySelector('h1.job-title, h1.t-24, .job-details-jobs-unified-top-card__job-title h1')?.innerText?.trim() || '';
    company  = document.querySelector('.job-details-jobs-unified-top-card__company-name, .topcard__org-name-link, .jobs-unified-top-card__company-name')?.innerText?.trim() || '';
    
    // if the user did not select text manually, extract automatically
    if (!isManual) {
      const descSelectors = [
        '#job-details', 
        '.jobs-description__content', 
        'article.jobs-description__container', 
        '.job-details-module__content', 
        '.jobs-box__html-content'
      ];
      
      for (const sel of descSelectors) {
        const nodes = document.querySelectorAll(sel);
        for (const node of nodes) {
          const text = node.innerText?.trim() || '';
          if (text.length > jobText.length) jobText = text;
        }
      }
      
      // trim extra content
      if (jobText) {
        const aboutIdx = jobText.indexOf('About the job');
        if (aboutIdx !== -1) jobText = jobText.substring(aboutIdx);
        
        const companyIdx = jobText.indexOf('About the company');
        if (companyIdx > 500) jobText = jobText.substring(0, companyIdx);
      }
    }
  }

  // ── Indeed ──
  else if (url.includes('indeed.com')) {
    position = document.querySelector('h1.jobsearch-JobInfoHeader-title, h1[data-testid="jobsearch-JobInfoHeader-title"]')?.innerText?.trim() || '';
    company  = document.querySelector('[data-testid="inlineHeader-companyName"], .jobsearch-InlineCompanyRating-companyHeader')?.innerText?.trim() || '';
    if (!isManual) jobText = document.querySelector('#jobDescriptionText, .jobsearch-jobDescriptionText')?.innerText?.trim() || '';
  }

  // ── Glassdoor ──
  else if (url.includes('glassdoor.com')) {
    position = document.querySelector('[data-test="job-title"], .job-title')?.innerText?.trim() || '';
    company  = document.querySelector('[data-test="employer-name"], .employer-name')?.innerText?.trim() || '';
    if (!isManual) jobText = document.querySelector('.jobDescriptionContent, [data-test="description"]')?.innerText?.trim() || '';
  }

  // ── Fallback (for other sites or when LinkedIn extraction fails) ──
  if (!isManual && !jobText) {
    const candidates = Array.from(document.querySelectorAll('article, main, [class*="job"], [class*="description"], .core-section-container'));
    let maxLen = 0;
    for (const el of candidates) {
      const text = el.innerText?.trim() || '';
      if (text.length > maxLen) {
        maxLen = text.length;
        jobText = text;
      }
    }
    // final cleanup when using the fallback path
    if (url.includes('linkedin.com') && jobText) {
      jobText = jobText.replace(/About the company[\s\S]*/i, '').trim();
      jobText = jobText.replace(/See how you compare to.*applicants[\s\S]*/i, '').trim();
    }
  }

  if (!position) position = title.split('|')[0].split('-')[0].trim();
  if (!company) {
    const parts = title.split('|');
    if (parts.length > 1) company = parts[1].trim();
  }

  if (jobText.length > 8000) jobText = jobText.substring(0, 8000) + '...';

  // ── detect exact source and Easy Apply status ──
  let source = 'other';
  if (url.includes('linkedin.com')) {
    let isEasy = false;
    const applyBtn = document.querySelector('.jobs-apply-button, .jobs-s-apply button');
    if (applyBtn) {
      const text = (applyBtn.innerText || '').toLowerCase();
      const html = applyBtn.innerHTML.toLowerCase();
      const isLink = applyBtn.tagName.toLowerCase() === 'a' || applyBtn.closest('a');
      if (text.includes('easy') || text.includes('semplice') || text.includes('rapida')) isEasy = true;
      else if (!isLink && !html.includes('external') && !html.includes('leave')) isEasy = true;
    }
    source = isEasy ? 'linkedin_easy' : 'linkedin_apply';
  } 
  else if (url.includes('indeed.com')) source = 'indeed';
  else if (url.includes('glassdoor.com')) source = 'glassdoor';
  else if (url.includes('infojobs')) source = 'infojobs';
  else if (url.includes('jobrapido')) source = 'jobrapido';
  else if (url.includes('monster')) source = 'monster';
  else if (url.includes('subito')) source = 'subito';
  else if (url.includes('welcometothejungle')) source = 'wttj';
  else if (url.includes('talent.io')) source = 'talent_io';
  else if (url.includes('adzuna')) source = 'adzuna';

  return { position, company, jobText, url, source };
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'extractJob') sendResponse(extractJobInfo());
  return true;
});