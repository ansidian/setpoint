// Untrusted HTML read only so deep (src/domain/boundedHtml.ts): what's kept, and where reading stops.
import render from 'dom-serializer';
import {isTag} from 'domhandler';
import type {ChildNode} from 'domhandler';
import {parseDocument} from 'htmlparser2';
import {expect, test} from 'vitest';
import {MAX_HTML_DEPTH, parseBounded} from '../src/domain/boundedHtml.ts';
import {parseFeed} from '../src/domain/newsFeeds.ts';
import {plainText} from '../src/domain/newsIngest.ts';
import {extractArticle} from '../src/domain/newsPages.ts';
import {textFromHtml} from '../src/providers/mime.ts';

/** How many elements deep the first branch that nests goes. */
function depth(nodes: ChildNode[]): number {
  let levels = 0;
  for (let at = nodes.find(isTag); at; at = at.children.find(isTag)) levels++;
  return levels;
}

test.each([
  ['a paragraph', '<p>Hi <b>there</b></p>'],
  ['tags left open', '<table><tr><td>One<td>Two<tr><td>Three'],
  ['elements that hold nothing', '<p>One<br>Two<img src="a.png" alt="A">Three</p>'.repeat(MAX_HTML_DEPTH)],
  ['nesting up to the limit', `${'<div>'.repeat(MAX_HTML_DEPTH)}Deep${'</div>'.repeat(MAX_HTML_DEPTH)}<p>After</p>`],
])('%s is read whole', (_, html) => {
  expect(render(parseBounded(html))).toBe(render(parseDocument(html)));
});

test.each(['<b>', '<div>', '<blockquote>'])('%s nested past the limit is read down to it, keeping what came before', tag => {
  const document = parseBounded(tag.repeat(MAX_HTML_DEPTH * 3));
  expect(depth(document.children)).toBe(MAX_HTML_DEPTH);
  expect(render(parseBounded(`<p>Before</p>${tag.repeat(MAX_HTML_DEPTH * 3)}`))).toMatch(/^<p>Before<\/p>/);
});

test('an email nested past the limit keeps the text above the nesting', () => {
  const text = textFromHtml(`<p>Before</p>${'<table><tr><td>'.repeat(MAX_HTML_DEPTH)}<p>Too deep</p>`);
  expect(text).toMatch(/^Before/);
  expect(text).not.toContain('Too deep');
});

// Far past the limit, and past what a walk that calls itself for each level can follow.
const NESTED = '<b>'.repeat(20_000);
const PROSE = 'The harbor opens its new pier on Saturday, with boats, music and food from noon until dark. '.repeat(4).trim();
const LINK = 'https://news.example.com/pier';

test('a feed summary nested past the limit keeps the text above the nesting', () => {
  expect(plainText(`<p>Before</p>${NESTED}Too deep`)).toBe('Before');
});

test('a feed with a summary nested past the limit keeps every item', () => {
  const item = (title: string, summary: string) => `<item><title>${title}</title><link>${LINK}/${title}</link><description><![CDATA[${summary}]]></description></item>`;
  const feed = parseFeed(`<rss><channel><title>Harbor</title>${item('One', `<p>Before</p>${NESTED}`)}${item('Two', 'Fine')}</channel></rss>`, LINK);
  expect(feed.items.map(({headline, summary}) => [headline, summary])).toEqual([['One', 'Before'], ['Two', 'Fine']]);
});

test('a feed whose own elements nest past the limit keeps the items above them', () => {
  const feed = parseFeed(`<rss><channel><title>Harbor</title><item><title>One</title><link>${LINK}</link></item>${'<x>'.repeat(20_000)}`, LINK);
  expect(feed.items.map(item => item.headline)).toEqual(['One']);
});

test('a news page nested past the limit keeps the article above the nesting', () => {
  expect(extractArticle(`<html><body><article><p>${PROSE}</p></article><div>${NESTED}Too deep`, LINK).text).toBe(PROSE);
});
