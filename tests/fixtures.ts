import type { CardData } from '../src/types';
let n = 0;
const C = (name: string, mana_cost: string, cmc: number, type_line: string, oracle_text: string, extra: Partial<CardData> = {}): CardData => ({
  id: 'id' + n++, oracle_id: 'o' + n, name, mana_cost, cmc, type_line, oracle_text, colors: [], color_identity: [], keywords: [], layout: 'normal', set: 'tst', collector_number: String(n), ...extra,
});
export const CARDS: CardData[] = [
  C('Forest', '', 0, 'Basic Land — Forest', '({T}: Add {G}.)', { produced_mana: ['G'] }),
  C('Island', '', 0, 'Basic Land — Island', '({T}: Add {U}.)', { produced_mana: ['U'] }),
  C('Plains', '', 0, 'Basic Land — Plains', '({T}: Add {W}.)', { produced_mana: ['W'] }),
  C('Command Tower', '', 0, 'Land', "{T}: Add one mana of any color in your commander's color identity.", { produced_mana: ['G', 'U', 'W'] }),
  C('Thornwood Falls', '', 0, 'Land', 'Thornwood Falls enters the battlefield tapped.\nWhen Thornwood Falls enters the battlefield, you gain 1 life.\n{T}: Add {G} or {U}.', { produced_mana: ['G', 'U'] }),
  C('Sol Ring', '{1}', 1, 'Artifact', '{T}: Add {C}{C}.', { produced_mana: ['C'] }),
  C('Arcane Signet', '{2}', 2, 'Artifact', "{T}: Add one mana of any color in your commander's color identity.", { produced_mana: ['W', 'U', 'G'] }),
  C('Llanowar Elves', '{G}', 1, 'Creature — Elf Druid', '{T}: Add {G}.', { power: '1', toughness: '1', produced_mana: ['G'] }),
  C('Cultivate', '{2}{G}', 3, 'Sorcery', 'Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle.'),
  C('Counterspell', '{U}{U}', 2, 'Instant', 'Counter target spell.'),
  C('Swords to Plowshares', '{W}', 1, 'Instant', 'Exile target creature. Its controller gains life equal to its power.'),
  C('Wrath of God', '{2}{W}{W}', 4, 'Sorcery', "Destroy all creatures. They can't be regenerated."),
  C('Rhystic Study', '{2}{U}', 3, 'Enchantment', 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.'),
  C('Serra Angel', '{3}{W}{W}', 5, 'Creature — Angel', 'Flying, vigilance', { power: '4', toughness: '4', keywords: ['Flying', 'Vigilance'] }),
  C('Grizzly Bears', '{1}{G}', 2, 'Creature — Bear', '', { power: '2', toughness: '2' }),
  C('Craterhoof Behemoth', '{5}{G}{G}{G}', 8, 'Creature — Beast', 'Haste\nWhen Craterhoof Behemoth enters the battlefield, creatures you control gain trample and get +X/+X until end of turn, where X is the number of creatures you control.', { power: '5', toughness: '5', keywords: ['Haste'] }),
  C('Harmonize', '{2}{G}{G}', 4, 'Sorcery', 'Draw three cards.'),
  C('Colossal Dreadmaw', '{4}{G}{G}', 6, 'Creature — Dinosaur', 'Trample', { power: '6', toughness: '6', keywords: ['Trample'] }),
  C('Hill Giant', '{3}{R}', 4, 'Creature — Giant', '', { power: '3', toughness: '3' }),
  C('Birds of Paradise', '{G}', 1, 'Creature — Bird', 'Flying\n{T}: Add one mana of any color.', { power: '0', toughness: '1', keywords: ['Flying'], produced_mana: ['W', 'U', 'B', 'R', 'G'] }),
  C('Tatyova, Benthic Druid', '{3}{G}{U}', 5, 'Legendary Creature — Merfolk Druid', 'Landfall — Whenever a land enters the battlefield under your control, you gain 1 life and draw a card.', { power: '3', toughness: '3' }),
  C('Beast Within', '{2}{G}', 3, 'Instant', 'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.'),
  C('Ferrous Lake', '', 0, 'Land', '{T}: Add {C}.\n{1}, {T}: Add {U}{R}.', { produced_mana: ['C', 'R', 'U'] }),
  C('Pull from Tomorrow', '{X}{U}{U}', 2, 'Instant', 'Draw X cards, then discard a card.'),
  C('Cascade Bluffs', '', 0, 'Land', '{T}: Add {C}.\n{U/R}, {T}: Add {U}{U}, {U}{R}, or {R}{R}.', { produced_mana: ['C', 'R', 'U'] }),
];
