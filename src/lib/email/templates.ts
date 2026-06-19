// On-brand transactional email templates (inline-styled HTML for email clients).
// Dawn-sky header + navy CTA, echoing the app. Each returns { subject, html }.

type Email = { subject: string; html: string };

const NAVY = "#1a1a2e";
const TEAL = "#085041";
const PAGE = "#f5f4f0";
const TEXT = "#2b2b33";
const MUTED = "#7a7a85";

function button(label: string, href: string): string {
  return `<a href="${href}" style="display:inline-block;background:${NAVY};color:#ffffff;text-decoration:none;font-size:15px;font-weight:500;padding:13px 26px;border-radius:10px;">${label}</a>`;
}

const DEFAULT_FOOTER =
  "You're receiving this because you started a free trial of Ultropic, the Singapore-first adaptive running coach.";

function wrap(opts: {
  preview: string;
  heading: string;
  bodyHtml: string;
  ctaLabel: string;
  ctaHref: string;
  footerHtml?: string;
}): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head>
<body style="margin:0;background:${PAGE};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${TEXT};">
  <span style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(opts.preview)}</span>
  <div style="max-width:520px;margin:0 auto;padding:24px 16px;">
    <div style="background:linear-gradient(135deg,#14152b 0%,#1f2348 60%,#2a2550 100%);border-radius:16px 16px 0 0;padding:22px 28px;color:#ffffff;font-size:18px;font-weight:500;">
      <span style="display:inline-block;width:22px;height:11px;background:#F4A15D;border-radius:11px 11px 0 0;vertical-align:middle;margin-right:8px;"></span>Ultropic
    </div>
    <div style="background:#ffffff;border:1px solid rgba(0,0,0,0.08);border-top:0;border-radius:0 0 16px 16px;padding:28px;">
      <h1 style="font-size:22px;font-weight:600;margin:0 0 14px;color:${NAVY};">${opts.heading}</h1>
      ${opts.bodyHtml}
      <div style="margin:24px 0 8px;">${button(opts.ctaLabel, opts.ctaHref)}</div>
    </div>
    <p style="color:${MUTED};font-size:12px;text-align:center;margin:18px 0 0;line-height:1.5;">
      ${opts.footerHtml ?? DEFAULT_FOOTER}
    </p>
  </div>
</body></html>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function p(text: string): string {
  return `<p style="font-size:15px;line-height:1.6;margin:0 0 12px;color:${TEXT};">${text}</p>`;
}

// Escaped at the source: the runner's name is user-controlled and only ever
// rendered into HTML email headings, so escape it here so every caller is safe.
const firstName = (name: string | null) =>
  escapeHtml((name?.trim().split(/\s+/)[0] ?? "there") || "there");

export function welcomeEmail(o: { name: string | null; appUrl: string }): Email {
  return {
    subject: "Welcome to Ultropic — your 14-day trial has begun",
    html: wrap({
      preview: "Your free trial is on. Let's build your first week.",
      heading: `Welcome, ${firstName(o.name)} 👋`,
      bodyHtml:
        p("Your <strong>14-day free trial</strong> is live. Ultropic will build an adaptive plan around your goal race and send structured workouts back to your watch.") +
        p("Open today's session to get started — and check back through the week as your plan adapts to how your runs actually go.") +
        p(`<span style="color:${MUTED};font-size:13px;">After your trial it's SGD 20/month. Cancel anytime.</span>`),
      ctaLabel: "Open today's plan",
      ctaHref: `${o.appUrl}/today`,
    }),
  };
}

export function trialHalfwayEmail(o: {
  name: string | null;
  daysLeft: number;
  appUrl: string;
}): Email {
  return {
    subject: "How's training going?",
    html: wrap({
      preview: `${o.daysLeft} days left on your free trial.`,
      heading: "How's the training feeling?",
      bodyHtml:
        p(`You're partway through your free trial — <strong>${o.daysLeft} days</strong> to go.`) +
        p("If you've logged a few runs, your plan has already started adapting around them. If life got busy, your coach can reshape the week — just ask.") +
        p(`<span style="color:${MUTED};font-size:13px;">After the trial it's SGD 20/month. Cancel anytime.</span>`),
      ctaLabel: "See this week",
      ctaHref: `${o.appUrl}/week`,
    }),
  };
}

export function trialEndingEmail(o: {
  name: string | null;
  daysLeft: number;
  appUrl: string;
}): Email {
  const when = o.daysLeft <= 1 ? "tomorrow" : `in ${o.daysLeft} days`;
  return {
    subject: `Your Ultropic trial ends ${when}`,
    html: wrap({
      preview: "Subscribe to keep your plan and coaching going.",
      heading: `Your free trial ends ${when}`,
      bodyHtml:
        p("To keep your adaptive plan, weekly re-planning, post-run feedback, and coach chat, subscribe before your trial ends.") +
        p('<strong>SGD 20/month.</strong> Cancel anytime — your plan picks up right where you left off.'),
      ctaLabel: "Subscribe now",
      ctaHref: `${o.appUrl}/dashboard`,
    }),
  };
}

/**
 * NOTIFICATION-ONLY email: tells the runner a coach message is waiting, shows a
 * short preview, and links back INTO the app (the in-app chat is the source of
 * truth — they do not reply by email). Carries a visible unsubscribe link; the
 * caller also sets the List-Unsubscribe header to the same URL.
 */
export function coachNotificationEmail(o: {
  name: string | null;
  preview: string;
  appUrl: string;
  unsubscribeUrl: string;
}): Email {
  const snippet = escapeHtml(o.preview.trim().slice(0, 180));
  return {
    subject: "Your coach left you a message",
    html: wrap({
      preview: o.preview.trim().slice(0, 90),
      heading: `${firstName(o.name)}, your coach checked in`,
      bodyHtml:
        p("You have a new message waiting in Ultropic:") +
        `<blockquote style="margin:0 0 12px;padding:12px 16px;border-left:3px solid ${TEAL};background:${PAGE};border-radius:8px;font-size:15px;line-height:1.6;color:${TEXT};">${snippet}${o.preview.length > 180 ? "…" : ""}</blockquote>` +
        p("Open the app to read it and reply to your coach there."),
      ctaLabel: "Open the conversation",
      ctaHref: `${o.appUrl}/coach`,
      footerHtml: `You're getting this because Ultropic is coaching you. <a href="${o.unsubscribeUrl}" style="color:${MUTED};text-decoration:underline;">Turn off these emails</a>.`,
    }),
  };
}

export function trialEndedEmail(o: {
  name: string | null;
  appUrl: string;
}): Email {
  return {
    subject: "Your free trial has ended — keep your plan going",
    html: wrap({
      preview: "Subscribe to resume your coaching. Your plan is safe.",
      heading: "Your free trial has ended",
      bodyHtml:
        p("Your training plan is safe — subscribe to pick up right where you left off, with coaching that keeps adapting to your runs.") +
        p("<strong>SGD 20/month.</strong> Cancel anytime."),
      ctaLabel: "Subscribe — SGD 20/month",
      ctaHref: `${o.appUrl}/subscribe`,
    }),
  };
}
