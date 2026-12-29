// Cheap local check that keeps plainly English chat away from DeepL, which
// bills every character sent, even when the text is already in the target
// language. It only has to catch the obvious cases: anything unsure goes to
// DeepL, whose own detection has the last word.

const words = s => s.trim().split(/\s+/);

const ENGLISH = new Set([
  ...words(`the and you your yours are was were been have has had can could would should will shall may might must
    not don't dont doesn't doesnt didn't didnt isn't isnt can't cant won't wont i'm im i'll ill i've ive it's its it that that's thats this these
    those there here they them their we we're our us she her his him who what when where why how which with without from for of at by as
    if then than or but because about into over after before again also just only very more most much many some any all every each both other
    another one two three four five first last next new old good bad big small same own up down out off back away now today tomorrow tonight
    yesterday soon later still already never always maybe please pls plz thanks thank thx ty sorry hello hi hey yes yeah yep ok okay nope
    sure nice great well lol lmao haha gg wp bro mate guys guy man everyone everybody someone somebody anyone anybody nobody nothing something anything
    get got getting give gave go goes going gone come comes coming came take took make made know knows think thought see saw look looks looking
    want wants need needs needed help send sends sent sending say said tell told ask asked use used using try trying tried let let's lets keep
    put find found work works working play playing build building built find wait waiting check online offline time times day days hour hours
    min mins minute minutes sec secs second seconds week night morning really too did does done be being am an so like than right left`),
  ...words(`attack attacks attacked attacking defend defending defense defence def deff off offense raid raids raiding farm farms farming troops troop
    village villages capital cap crop cropper oasis hero wall wave waves cata catas catapult catapults ram rams siege snipe sniping fake fakes real
    incoming incomings scout scouts scouting push resources res wood clay iron wheat sitter sitters alliance ally enemy target targets
    land lands landing hit hits spike settle settlers chief chiefs conquer hammer anvil reinforce reinforcement reinforcements reins support
    level lvl build pop population travco discord asap eta`),
]);

// Short words that also exist in other languages the alliance speaks; they say
// nothing either way.
const NEUTRAL = new Set(words('a i to do on no me he in is was will so an man am of my as at us an o u e s t m d'));

const MIN_WORDS = 2;
const ENGLISH_SHARE = 0.4;

// Drops what isn't prose: links, mentions, custom emoji, code, coordinates.
export function proseOf(text) {
  return String(text ?? '')
    .replace(/```[\s\S]*?```|`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<(?:a?:\w+:|[@#][!&]?|t:|\/[^:>]+:)[^>]*>/g, ' ')
    .replace(/@\S+/g, ' ');
}

export function needsTranslation(text) {
  const tokens = (proseOf(text).toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{M}']+/gu) ?? [])
    .filter(w => /\p{L}/u.test(w));
  if (tokens.length < MIN_WORDS) return false;
  if (tokens.some(w => /[^\p{Script=Latin}\p{M}']/u.test(w))) return true;
  const telling = tokens.filter(w => !NEUTRAL.has(w));
  if (telling.length === 0) return false;
  return telling.filter(w => ENGLISH.has(w)).length / telling.length < ENGLISH_SHARE;
}
