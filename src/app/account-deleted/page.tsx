import Link from "next/link";
import type { Metadata } from "next";

import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Account deleted | Ultropic",
};

function Mark() {
  return (
    <svg width="32" height="32" viewBox="0 0 48 48" aria-hidden="true">
      <rect width="48" height="48" rx="13" fill="#1A1A2E" />
      <path d="M14 30 A10 10 0 0 1 34 30 Z" fill="#F4A15D" />
      <line
        x1="11"
        y1="30"
        x2="37"
        y2="30"
        stroke="#9FE1CB"
        strokeLinecap="round"
        strokeWidth="2.8"
      />
    </svg>
  );
}

export default function AccountDeletedPage() {
  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="account-deleted-title">
        <div className={styles.brand}>
          <Mark />
          <span>Ultropic</span>
        </div>
        <div className={styles.status} aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none">
            <path
              d="M20 6 9 17l-5-5"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2.4"
            />
          </svg>
        </div>
        <h1 id="account-deleted-title" className={styles.title}>
          Your account has been deleted
        </h1>
        <p className={styles.body}>
          Your Ultropic account is closed and your personal app data has been
          removed. You can close this tab now.
        </p>
        <p className={styles.note}>
          A minimal deletion record may be kept temporarily for fraud prevention,
          as described in the confirmation email.
        </p>
        <Link className={styles.action} href="/login">
          Back to sign in
        </Link>
      </section>
    </main>
  );
}
