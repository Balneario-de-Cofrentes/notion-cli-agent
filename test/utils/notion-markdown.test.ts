import { describe, it, expect } from 'vitest';
import {
  normalizeMentionWhitespace,
  locateVisibleText,
  explainUnmatchedFind,
  extractDiscussionQuotes,
} from '../../src/utils/notion-markdown';

describe('normalizeMentionWhitespace()', () => {
  it('collapses a trailing newline in a page mention title so the list item stays whole', () => {
    const md = '1. First\n2. See <mention-page url="https://app.notion.com/p/abc">Guía\n</mention-page> now\n3. Third\n';
    expect(normalizeMentionWhitespace(md)).toBe(
      '1. First\n2. See <mention-page url="https://app.notion.com/p/abc">Guía</mention-page> now\n3. Third\n',
    );
  });

  it('collapses leading blank lines and inner newlines (real case: "\\n\\n🧍 Proceso…")', () => {
    const md = '- <mention-page url="https://app.notion.com/p/x">\n\n🧍 Proceso de\nPreparación</mention-page> — **validar**\n';
    expect(normalizeMentionWhitespace(md)).toBe(
      '- <mention-page url="https://app.notion.com/p/x">🧍 Proceso de Preparación</mention-page> — **validar**\n',
    );
  });

  it('handles database mentions and leaves self-closing mentions and other text alone', () => {
    const md = 'a <mention-database url="u">DB\n</mention-database> b <mention-page url="v"/>\nline two\n';
    expect(normalizeMentionWhitespace(md)).toBe(
      'a <mention-database url="u">DB</mention-database> b <mention-page url="v"/>\nline two\n',
    );
  });
});

describe('locateVisibleText()', () => {
  it('finds text that crosses a comment anchor and returns the raw fragment', () => {
    const md = 'Avisar a <span discussion-urls="discussion://p/b/d">Mantenimiento según</span> el plan.';
    expect(locateVisibleText(md, 'Avisar a Mantenimiento')).toEqual({
      raw: 'Avisar a <span discussion-urls="discussion://p/b/d">Mantenimiento',
      markup: ['comment anchor'],
    });
  });

  it('reports colour spans, mentions and emphasis', () => {
    expect(locateVisibleText('x <span color="red">rojo</span> y', 'x rojo y')?.markup).toEqual(['colour']);
    expect(locateVisibleText('ver **esto** ya', 'ver esto ya')?.markup).toEqual(['bold/italic']);
    expect(locateVisibleText('Por <mention-user url="user://1">Ana</mention-user> hoy', 'Por Ana hoy')?.markup)
      .toEqual(['mention']);
  });

  it('includes the opening tag when the text starts where the anchor starts (real case)', () => {
    const md = '**<span discussion-urls="discussion://p/b/d">Emergencias</span> médicas**\nTodo';
    expect(locateVisibleText(md, 'Emergencias médicas')).toEqual({
      raw: '**<span discussion-urls="discussion://p/b/d">Emergencias</span> médicas**',
      markup: ['bold/italic', 'comment anchor'],
    });
  });

  it('names the span a match only leaves, when it starts inside it', () => {
    const md = 'A <span color="red">roj</span><span discussion-urls="discussion://p/b/d">o vivo</span> fin';
    expect(locateVisibleText(md, 'vivo fin')?.markup).toEqual(['comment anchor']);
  });

  it('returns null when the text is not on the page', () => {
    expect(locateVisibleText('nothing here', 'missing')).toBeNull();
  });
});

describe('explainUnmatchedFind()', () => {
  it('explains a match that crosses markup and shows the raw fragment', () => {
    const md = 'Avisar a <span discussion-urls="discussion://p/b/d">Mantenimiento</span> ya.';
    const msg = explainUnmatchedFind(md, 'a Mantenimiento ya')!;
    expect(msg).toContain('comment anchor');
    expect(msg).toContain('a <span discussion-urls="discussion://p/b/d">Mantenimiento</span> ya');
    expect(msg).toContain('fragment that does not cross');
  });

  it('returns null when the text is genuinely absent', () => {
    expect(explainUnmatchedFind('foo', 'bar')).toBeNull();
  });
});

describe('extractDiscussionQuotes()', () => {
  it('maps each discussion id to the plain anchored text, including shared and nested spans', () => {
    const md = [
      'A <span discussion-urls="discussion://p/b1/d1">uno <span color="red">rojo</span></span> fin',
      '**<span discussion-urls="discussion://p/b2/d2, discussion://p/b2/d3">Emergencias</span> médicas**',
    ].join('\n');
    expect(extractDiscussionQuotes(md)).toEqual(new Map([
      ['d1', 'uno rojo'],
      ['d2', 'Emergencias'],
      ['d3', 'Emergencias'],
    ]));
  });
});
