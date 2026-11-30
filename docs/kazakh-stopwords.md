# Kazakh stopword list

For the n8n *Stopword lists* node, `EXTRA_STOPWORDS.kk`. Used only when Kazakh is the **target** language of an extraction job with translation suggestions; wildcards-only jobs don't use it. Kazakh is target only because it's written in Cyrillic, and stage 1 reads Latin script only.

**How it's used.** The list marks where a candidate phrase ends: a stopword can never be inside a term. So two kinds of mistake matter:

- A **missing** function word lets phrases run together (*және клапан* instead of *клапан*).
- A **wrong** entry (a content word) cuts real terms in half. When in doubt, leave a word out.

**How it was made.** The same way as the Kyrgyz list (`docs/kyrgyz-stopwords.md`), the closest language: the English YAKE list as a checklist, keeping only function words, with the case forms of pronouns and demonstratives added, then cutting every entry that could plausibly sit inside a term. The Kyrgyz decisions on what to leave out were applied to the Kazakh equivalents. 239 words. **No native speaker has reviewed it.**

**Script.** Cyrillic only. Kazakhstan is moving to a Latin alphabet (*және* → *jäne*); if clients send Latin-script Kazakh, those words need adding too, or a separate entry.

**Checking it without a reviewer.** With a Kazakh TMX or glossary: any list word found inside a real glossary term should come out; frequent TMX words not on the list are likely missing stopwords. In live jobs: if *AI corrected* translations keep being cut short or running on around one word, that word is the one to change.

## The list, by group

| Group | English equivalents | Kazakh words |
|---|---|---|
| Conjunctions and linking words | and, or, but, however, because, therefore, so, that is, if, otherwise, moreover, as for, then, now, for example, also | және, мен, бен, пен, немесе, не, бірақ, алайда, дегенмен, өйткені, сондықтан, демек, сонымен, яғни, егер, әйтпесе, әрі, ал, сосын, сонда, енді, мысалы, сондай-ақ |
| Particles | also, too, again, even, only, just, question particles, yes, thanks | да, де, та, те, тағы, тіпті, ғана, қана, тек, ма, ме, ба, бе, па, пе, ғой, иә, рақмет |
| Postpositions | for, about, via, by/according to, like, as, until, after, since, from, towards, despite, together, instead of, outside/beyond, during, when, per, by (agent), than | үшін, туралы, жөнінде, жайында, жайлы, арқылы, бойынша, сияқты, секілді, ретінде, дейін, шейін, кейін, соң, бері, бастап, қарай, қарамастан, бірге, орнына, тыс, кезінде, кезде, сайын, тарапынан, гөрі |
| Personal pronouns, all cases (nominative, genitive, dative, accusative, locative, ablative, instrumental) | I, you, he/she/it, we, they, me, my, him, his... | менің, маған, мені, менде, менен, менімен, сен, сенің, саған, сені, сенде, сенен, ол, оның, оған, оны, онда, одан, онымен, біз, біздің, бізге, бізді, бізде, бізден, бізбен, сіз, сіздің, сізге, сізді, сізде, сізден, сізбен, сіздер, сіздердің, сіздерге, сіздерді, сіздерде, сіздерден, сендер, олар, олардың, оларға, оларды, оларда, олардан, олармен |
| Reflexive (self, own, each other) | self, itself, own, each other | өз, өзі, өзім, өзің, өзіміз, өздері, өзінің, өзіне, өзін, өзінде, өзінен, бір-бірі, бір-бірін, бір-біріне |
| Demonstratives, all cases | this, that, these, those, here, there, such, so much | бұл, мұның, бұның, бұған, мұны, мұнда, бұдан, мұнан, мұнымен, бұлар, бұлардың, бұларға, бұларды, бұларда, бұлардан, осы, осының, осыған, осыны, осында, осыдан, осымен, осылар, сол, соның, соған, соны, содан, солар, анау, мына, мынау, мұндай, ондай, осындай, сондай, сонша, осынша, мұнша |
| Question words | who, what, where, when, how, which, what kind, how much, how many, why | кім, кімнің, кімге, кімді, ненің, неге, нені, қайда, қайдан, қашан, қалай, қай, қандай, қанша, неше, неліктен |
| Quantifiers | all, every, each, some, several, none, nothing, thing, other, both | барлық, барлығы, бәрі, бәрін, бәріне, бәрінен, әр, әрбір, кейбір, бірнеше, еш, ешбір, ештеңе, нәрсе, басқа, басқалар, екеуі |
| Adverbs of degree and time | very, too, most, completely, at all, especially, mainly, usually, always, constantly, now, still/yet, previously, later, immediately, maybe, approximately | өте, тым, ең, әбден, мүлдем, әсіресе, негізінен, әдетте, әрдайым, үнемі, қазір, әлі, бұрын, кейінірек, дереу, бәлкім, шамамен |
| Auxiliary and finite verb forms | be/is/was, there is/isn't, not, must, should, said/called, do/make | болады, болған, болып, болса, болмайды, болды, болуы, болғанда, болғандықтан, екен, емес, бар, жоқ, керек, тиіс, деп, деген, делінген, дейді, етеді, етіп, етіледі |

*мен* is in the conjunctions (and, with) and is also the pronoun *I*.

## Left out, and why

| Kind | Examples | Why |
|---|---|---|
| Became an ending or nothing at all | articles; of, in, at, on, to, from (case endings *-ның, -да, -ға, -дан*); possessives (endings; the genitive pronouns *менің, оның…* are in the list instead); am, is, are | A stopword list only matches whole words. |
| Would cut real Kazakh terms in half | *көп, аз* (*көп функциялы*); *қарсы* (*өртке қарсы қорғау*); *қайта* (*қайта өңдеу*); *себебі* (also *its reason*); *сәйкес* (also *suitable*); *байланысты, қатысты* (from *байланыс*, connection); *арналған* (designed for); *өзара* (*өзара әрекеттесу*, interaction); *бүкіл*; *қажет, мүмкін* | Content words in Kazakh, or they start compound terms. |
| Verbal nouns and participles | *ету, болу, етілген, еткен, болатын* (*қамтамасыз ету жүйесі*, *рұқсат етілген жүктеме*) | They appear inside terms. Only finite and converb forms of *болу, ету, деу* are kept. |
| Place words | *ішінде, арасында, алдында, артында, астында, үстінде, жанында, сыртында* | Uncertain, as for Kyrgyz. |
| Numbers | *бір, екі, үш, бірінші…* | They start technical terms (*үш фазалы қозғалтқыш*). *бірнеше* (several) and *екеуі* (both) are kept. |
| Ambiguous | *ана* (that, also *mother*); *шығар* (perhaps, also *take out*); *тұр, жатыр, алады* (auxiliaries that are also full verbs) | A wrong entry does more harm than a missing one. |

## Possible later improvements

- **Word endings** (`SUFFIXES.kk`) would let case forms count as one translation in *Match translations*. Kazakh endings follow vowel harmony, so the list is long; worth doing if suggestions often split across forms.
- **`бойынша` as a connector** (`CONNECTORS.kk`) would keep phrases like *пайдалану бойынша нұсқаулық* (instructions for use) whole, as *di* does in Italian. Left as a stopword for now, matching Kyrgyz.
