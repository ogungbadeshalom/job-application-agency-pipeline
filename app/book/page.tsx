import type { Metadata } from 'next';
import BookClient from './BookClient';

export const metadata: Metadata = {
  title: 'Book a call — Pitchr',
  description: 'Pick a time and talk to Shalom about running your job campaign.',
};

export default function BookPage() {
  return <BookClient />;
}
