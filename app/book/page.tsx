import type { Metadata } from 'next';
import BookClient from './BookClient';
import CalEmbed from './CalEmbed';

export const metadata: Metadata = {
  title: 'Book a call — Pitchr',
  description: 'Pick a time and talk to Shalom about running your job campaign.',
};

// When CALCOM_EMBED_LINK is set (e.g. https://cal.com/shalom/intro), the page
// renders the Cal.com inline embed — slots, calendar sync, reminders and video
// links are handled by Cal.com, and bookings land in Pitchr via the webhook at
// /api/bookings/calcom. Without it, the built-in slot engine takes over.
export default function BookPage() {
  const calLink = process.env.CALCOM_EMBED_LINK?.trim();
  if (calLink) return <CalEmbed calLink={calLink} />;
  return <BookClient />;
}
