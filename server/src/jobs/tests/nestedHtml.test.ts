// Job pages and descriptions of deeply nested tags: what stands above the nesting is still read.
import {expect, test} from 'vitest';
import {htmlToMarkdown} from '../markdown.ts';
import {governmentJobsResults, pagePosting} from '../web.ts';

// Past what a walk that calls itself for each level can follow.
const NESTED = '<b>'.repeat(20_000);
const PROSE = 'The harbor is hiring a manager for its new pier, to run its boats, its music and its food stands. '.repeat(4).trim();
const LINK = 'https://jobs.example.com/pier';

test('a job description nested past the limit keeps the words above the nesting', () => {
  expect(htmlToMarkdown(`<p>${PROSE}</p>${NESTED}Too deep`)).toBe(PROSE);
});

test('a job page nested past the limit is read from what came before the nesting', () => {
  expect(pagePosting(`<html><head><title>Pier manager</title></head><body><main><p>${PROSE}</p>${NESTED}Too deep`, LINK)).toMatchObject({title: 'Pier manager', text: PROSE});
});

test('job search results nested past the limit keep the results above the nesting', () => {
  const result = '<li class="job-item"><a class="job-details-link" href="/jobs/1">Pier manager</a><span class="job-organization">Harbor City</span></li>';
  expect(governmentJobsResults(`<ul>${result}<li class="job-item">${NESTED}`, LINK).map(job => job.title)).toEqual(['Pier manager']);
});
