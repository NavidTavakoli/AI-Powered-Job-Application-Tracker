<div align="center">

# 🧠 AI-Powered Job Application Tracker

### Track smarter. Tailor faster. Interview better.

A personal, AI-powered job application tracking system built for speed and insight.

<p>
  <img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Workers-F38020?style=for-the-badge&logo=cloudflare&logoColor=white" />
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-Neon-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" />
  <img alt="Google Gemini" src="https://img.shields.io/badge/Google-Gemini_AI-4285F4?style=for-the-badge&logo=google&logoColor=white" />
  <img alt="Telegram Bot" src="https://img.shields.io/badge/Telegram-Bot-26A5E4?style=for-the-badge&logo=telegram&logoColor=white" />
  <img alt="Chrome Extension" src="https://img.shields.io/badge/Chrome-Extension-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white" />
  <img alt="License MIT" src="https://img.shields.io/badge/License-MIT-green?style=for-the-badge" />
</p>

![Overview](images/overview_schema.png)

</div>

---

## 📌 Overview

This project automates the tedious parts of job hunting by analyzing job descriptions with **Google Gemini AI**, tracking applications in a **Serverless PostgreSQL** database, managing statuses via a **Telegram Bot**, and scraping job boards using a custom **Chrome Extension** — all running on a highly efficient serverless stack.

### What it does at a glance

| Capability | Outcome |
| :--- | :--- |
| 🤖 AI job analysis | Scores each job against your resume across technical, experience, and domain fit. |
| 📄 Resume tailoring | Uses RAG to suggest specific resume bullet improvements for each role. |
| 🌐 Job scraping | Extracts job data from LinkedIn, Indeed, Glassdoor, and 10+ job boards. |
| 📱 Telegram control | Lets you manage the whole pipeline from chat commands. |
| 📊 Workflow automation | Sends daily digests, interview reminders, and ghosting alerts. |
| 🎙️ Interview practice | Simulates technical interview questions with resume-aware AI context. |

---

## 🎯 Motivation

I built this tool to solve a personal pain point: applying for jobs is repetitive and tracking them in spreadsheets is inefficient. I wanted a system that not only tracks my applications but actually *helps* me land the job by scoring my resume against job descriptions, suggesting tailored improvements using RAG (Retrieval-Augmented Generation), and preparing me for interviews.

---

## ✨ Features

<table>
  <tr>
    <td width="50%">
      <h3>🤖 AI Job Analysis</h3>
      <p>Auto-extracts job descriptions and uses Gemini to score technical, experience, and domain matches.</p>
    </td>
    <td width="50%">
      <h3>📄 RAG-Powered Resume Tailoring</h3>
      <p>Suggests specific bullet-point improvements based on each job, referencing a vector-embedded Knowledge Base of your past experiences.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>🧩 Multi-Profile Support</h3>
      <p>Switch seamlessly between different career profiles (e.g., Data Engineer vs. Backend Developer).</p>
    </td>
    <td width="50%">
      <h3>🌐 Chrome Extension Scraper</h3>
      <p>One-click extraction from LinkedIn, Indeed, Glassdoor, and 10+ other job boards.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <h3>📱 Telegram Command Center</h3>
      <p>Manage your entire pipeline, search history, update statuses, and generate LinkedIn posts directly from Telegram.</p>
    </td>
    <td width="50%">
      <h3>📊 Automated Workflows</h3>
      <p>GitHub Actions trigger daily digests, upcoming interview reminders, and "ghost" detection for unresponsive employers.</p>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <h3>🎙️ Audio Interview Simulator</h3>
      <p>A real-time audio interface where you can practice technical questions with an AI persona context-aware of your resume.</p>
    </td>
  </tr>
</table>

---

## 🏗️ Architecture & Tech Stack

![Architecture](images/Architecture.png)

This project is built with zero recurring costs in mind, utilizing modern serverless infrastructure.

| Layer | Component | Technology Used |
| :--- | :--- | :--- |
| 🖥️ Client | **Frontend / Extension** | Vanilla JS, HTML/CSS, Chrome MV3 |
| ⚡ Edge | **Backend API** | Cloudflare Workers (ES Modules) |
| 🗄️ Data | **Database** | Neon (Serverless PostgreSQL) + `pgvector` |
| 🧠 Intelligence | **AI / LLM** | Google Gemini (Configurable via `src/prompts.js`) |
| 🧰 Storage | **Caching / Storage** | Cloudflare KV |
| 🔁 Automation | **CI/CD & Cron Jobs** | GitHub Actions |
| 💬 Messaging | **Notifications** | Telegram Bot API |

---

## 📁 Project Structure

```text
AI-Powered Job Application Tracker/
├── worker.js                  # Cloudflare Worker entry point
├── index.html                 # Web dashboard (Single-page application)
├── wrangler.toml              # Cloudflare configuration
└── src/
    ├── config.js              # CORS, helpers, UI constants
    ├── prompts.js             # Gemini AI System Prompts & configuration
    ├── gemini.js              # LLM integration, Embeddings, RAG search
    ├── auth.js                # JWT authentication logic
    ├── tailor.js              # AI Resume Tailoring logic
    ├── telegram.js            # Telegram Bot command handlers
    └── routes.js              # REST API endpoints
```

---

## 🗄️ Database Schema

The core data relies on a relational model hosted on [Neon](https://neon.tech), utilizing `pgvector` for semantic search.

| Table | Purpose |
| :--- | :--- |
| `applications` | Core table storing job details, AI match scores, cover letters, and current status. |
| `application_events` | Tracks status changes and schedules (e.g., HR interview dates). |
| `knowledge_base` | Stores resume chunks (projects, skills, education) with `vector(768)` embeddings for RAG. |
| `settings` | Key-value store for dynamic system prompts and active profiles. |

---

## 🚀 Setup & Deployment Guide

### Prerequisites

| Requirement | Link |
| :--- | :--- |
| Cloudflare account | [cloudflare.com](https://cloudflare.com) |
| Neon account | [neon.tech](https://neon.tech) |
| Google AI Studio API key | [aistudio.google.com](https://aistudio.google.com) |
| Telegram Bot Token | [@BotFather](https://t.me/BotFather) |
| Node.js & Wrangler CLI | [Wrangler Docs](https://developers.cloudflare.com/workers/wrangler/) |

### 1. Database Initialization

Create a new Neon project and run the provided SQL script (found in the repository docs) to create the tables, enable the `vector` extension, and set up the `applications_with_ghost` view.

### 2. Cloudflare Worker Deployment

```bash
npm install
wrangler login

# Set secure environment variables
wrangler secret put DATABASE_URL
wrangler secret put GEMINI_API_KEY
wrangler secret put TELEGRAM_TOKEN
wrangler secret put TELEGRAM_CHAT_ID
wrangler secret put DASHBOARD_PASS
wrangler secret put JWT_SECRET

# Create KV namespace and add its ID to wrangler.toml
wrangler kv:namespace create JOB_TRACKER_KV

# Deploy to Cloudflare edge network
wrangler deploy
```

Configure your Telegram Webhook to point to your new Worker URL:

```text
https://api.telegram.org/bot<YOUR_TOKEN>/setWebhook?url=https://<your-worker>.workers.dev/telegram
```

### 3. Chrome Extension

1. Open Chrome and navigate to `chrome://extensions`.
2. Enable **Developer Mode**.
3. Click **Load unpacked** and select this project folder.
4. Open the extension settings (⚙) and input your Worker URL and Dashboard Password.

---

## 🤖 Telegram Bot Capabilities

| **Command** | **Action** |
| :--- | :--- |
| `/status` | Full pipeline overview (totals, conversion rates, avg match score). |
| `/week` | Rolling 7-day summary of activity. |
| `/interviews` | Lists upcoming scheduled interviews. |
| `/linkedin` | AI-generates a LinkedIn post based on your provided draft/topic. |
| *Send Job URL* | Auto-scrapes and analyzes the job via Gemini. |
| *Company Name* | Fuzzy searches your application history. |

---

## 🔐 Environment Variables

| Variable | Description |
| :--- | :--- |
| `DATABASE_URL` | Neon PostgreSQL connection string. |
| `GEMINI_API_KEY` | Google Gemini API key. |
| `TELEGRAM_TOKEN` | Telegram bot token. |
| `TELEGRAM_CHAT_ID` | Authorized Telegram chat ID. |
| `DASHBOARD_PASS` | Password used to access the dashboard/extension. |
| `JWT_SECRET` | Secret key for JWT authentication. |

---

## 📄 License

This project is licensed under the **MIT License**. Feel free to fork, modify, and use it to land your next dream job!

<div align="center">

### ⭐ If this project helps you, consider starring the repository.

Built to make job hunting less repetitive — and a lot more strategic.

</div>
