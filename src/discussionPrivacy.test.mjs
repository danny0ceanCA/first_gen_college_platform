import assert from 'node:assert/strict';
import test from 'node:test';
import {containsDiscussionContact, discussionAuthor} from './discussionPrivacy.mjs';

test('discussion author labels use a first name and never fall back to account identifiers', () => {
 assert.equal(discussionAuthor('  María López ', 'Member'), 'María');
 assert.equal(discussionAuthor('Jean-Luc Martin', 'Member'), 'Jean-Luc');
 assert.equal(discussionAuthor('Zoë', 'Member'), 'Zoë');
 assert.equal(discussionAuthor('maria@example.test', 'Member'), 'Member');
 assert.equal(discussionAuthor('5305550142', 'Member'), 'Member');
 assert.equal(discussionAuthor(undefined, 'Member'), 'Member');
});

test('discussion contact checks reject common email and phone formats in English and Spanish', () => {
 for (const message of [
  'Email me at family+college@example.test.', 'family %40 example.test',
  'family [at] example [dot] test', 'Mi correo es familia arroba ejemplo punto com',
  'Call (530) 555-0142', '5305550142', '555-0142', '530/555/0142',
  'Llámame al +52 55 5555 0142', 'Text ５３０‐５５５‐０１４２',
  'Contact me via tel:5550142',
 ]) assert.equal(containsDiscussionContact(message), true, message);
});

test('ordinary discussion text, first-name mentions, and college dates still pass', () => {
 for (const message of [
  '@María, what classes are you taking?', '¿Cuánto cuesta? $19,500 por año.',
  'Applications for 2025–2026 open on 2025-10-01.',
  'The deadline is 10/01/2025.', 'My GPA is 3.75.', 'See https://studentaid.gov.',
 ]) assert.equal(containsDiscussionContact(message), false, message);
});
