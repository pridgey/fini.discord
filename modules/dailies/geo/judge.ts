import { continentOf } from "./continents";
import type { GeocodedGuess, GuessLevel, PlaceInfo } from "./geocode";
import { distanceKm, type LatLon } from "./score";

/**
 * How a guess is paid: a run of yes-or-no checks, each worth a set amount of
 * coin. The town is the last rung: nobody needs to, or should, place a photo
 * closer than that. (A bonus for landing close used to follow it; it mostly
 * paid for where in town the photo happened to be taken.)
 *
 * - The two hemispheres are freebies, judged on their own.
 * - Continent, country, province and town are a ladder: each needs the one
 *   before it, and a guess only climbs as far as it named. "Japan" can earn
 *   the country, never the prefecture it happens to land in.
 *
 * No judgement calls: the same answer and guess always pay the same.
 */

export const PAY = {
  northSouth: 10,
  eastWest: 10,
  continent: 15,
  country: 25,
  province: 40,
  city: 50,
} as const;

/**
 * A guess this close counts as the right town even when the names differ -
 * Tokyo's wards are towns of their own to OpenStreetMap, so a spot in Chiyoda
 * is not, by name, in "Tokyo". It also stands in for the town when the photo
 * was taken somewhere no town is named.
 */
const SAME_TOWN_KM = 10;

export type Check = {
  kind: keyof typeof PAY;
  /** What was being checked, as the reveal says it: "Europe", "France". */
  label: string;
  /** Earned; missed; or never judged, because an earlier rung was missed or the guess didn't name this far. */
  outcome: "earned" | "missed" | "locked";
  fc: number;
  /** Why a check was missed or locked, for the reveal. */
  note?: string;
};

export type Verdict = {
  km: number;
  checks: Check[];
  total: number;
};

export type JudgedAnswer = LatLon & { place: PlaceInfo };

const normalise = (name: string | undefined) =>
  name
    ?.normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();

const sameName = (a: string | undefined, b: string | undefined) =>
  !!a && !!b && normalise(a) === normalise(b);

/**
 * Cities whose wards OpenStreetMap files as towns of their own. A spot in
 * Suginami is in Tokyo all the same - Tokyo's 23 special wards are the city
 * proper - so naming the city names the town. Only the wards: Hachioji is in
 * Tokyo prefecture, not the city, and naming "Tokyo" doesn't reach it.
 */
const CITY_WARDS: { countryCode: string; city: string; wards: string[] }[] = [
  {
    countryCode: "JP",
    city: "Tokyo",
    wards: [
      "Adachi",
      "Arakawa",
      "Bunkyo",
      "Chiyoda",
      "Chuo",
      "Edogawa",
      "Itabashi",
      "Katsushika",
      "Kita",
      "Koto",
      "Meguro",
      "Minato",
      "Nakano",
      "Nerima",
      "Ota",
      "Setagaya",
      "Shibuya",
      "Shinagawa",
      "Shinjuku",
      "Suginami",
      "Sumida",
      "Taito",
      "Toshima",
    ],
  },
];

/** "Suginami City", "Suginami Ward" and "Suginami-ku" are all Suginami. */
const wardName = (name: string | undefined) =>
  normalise(name)?.replace(/(\s+(city|ward)|-ku)$/, "");

/** Whether `town` is one of the wards of the city named `city`. */
const isWardOf = (
  town: string | undefined,
  city: string | undefined,
  countryCode: string | undefined,
) => {
  const ward = wardName(town);
  return (
    !!ward &&
    CITY_WARDS.some(
      (entry) =>
        entry.countryCode === countryCode &&
        sameName(entry.city, city) &&
        entry.wards.some((name) => wardName(name) === ward),
    )
  );
};

const LEVELS: GuessLevel[] = ["country", "province", "city"];
const named = (guess: GeocodedGuess, level: GuessLevel) =>
  LEVELS.indexOf(guess.level) >= LEVELS.indexOf(level);

export const judgeGuess = (
  guess: GeocodedGuess,
  answer: JudgedAnswer,
): Verdict => {
  const km = distanceKm(guess, answer);
  const checks: Check[] = [];

  const north = answer.lat >= 0;
  checks.push({
    kind: "northSouth",
    label: north ? "Northern hemisphere" : "Southern hemisphere",
    outcome: guess.lat >= 0 === north ? "earned" : "missed",
    fc: PAY.northSouth,
  });
  const east = answer.lon >= 0;
  checks.push({
    kind: "eastWest",
    label: east ? "Eastern hemisphere" : "Western hemisphere",
    outcome: guess.lon >= 0 === east ? "earned" : "missed",
    fc: PAY.eastWest,
  });

  // The ladder. `climbing` turns false at the first rung missed.
  let climbing = true;
  const rung = (
    kind: Check["kind"],
    label: string,
    right: boolean,
    level: GuessLevel | null,
    missNote?: string,
  ) => {
    const fc = PAY[kind];
    if (!climbing) {
      checks.push({
        kind,
        label,
        outcome: "locked",
        fc,
        note: "needs the step before",
      });
      return;
    }
    if (level && !named(guess, level)) {
      climbing = false;
      checks.push({
        kind,
        label,
        outcome: "locked",
        fc,
        note: `your guess named a ${guess.level}, not a ${level === "city" ? "town" : level}`,
      });
      return;
    }
    if (!right) climbing = false;
    checks.push({
      kind,
      label,
      outcome: right ? "earned" : "missed",
      fc,
      note: right ? undefined : missNote,
    });
  };

  const answerContinent = continentOf(answer.place.countryCode);
  const guessContinent = continentOf(guess.place.countryCode);
  rung(
    "continent",
    answerContinent ?? "Continent",
    !!answerContinent && answerContinent === guessContinent,
    null,
    guessContinent ? `you said ${guessContinent}` : undefined,
  );

  rung(
    "country",
    answer.place.country ?? "Country",
    !!answer.place.countryCode &&
      answer.place.countryCode === guess.place.countryCode,
    "country",
    guess.place.country ? `you said ${guess.place.country}` : undefined,
  );

  // A country with no provinces (Singapore, Monaco) gives this rung away.
  const noProvinces = !answer.place.provinceCode && !answer.place.province;
  const sameProvince =
    noProvinces ||
    (answer.place.provinceCode && guess.place.provinceCode
      ? answer.place.provinceCode === guess.place.provinceCode
      : sameName(answer.place.province, guess.place.province));
  rung(
    "province",
    answer.place.province ?? "Province",
    sameProvince,
    noProvinces ? null : "province",
    guess.place.province ? `you said ${guess.place.province}` : undefined,
  );

  // A city that is also a state: OpenStreetMap answers "Mexico City" with the
  // state, placed miles from the spot, but the name is the town's all the same.
  // Tokyo is one too, and its wards are towns to OpenStreetMap: "Tokyo"
  // names a spot in Suginami.
  const wardOfGuess = (name: string | undefined) =>
    isWardOf(answer.place.city, name, answer.place.countryCode);
  const namedTownAsProvince =
    guess.level === "province" &&
    (sameName(answer.place.city, guess.place.province) ||
      wardOfGuess(guess.place.province));
  const sameTown =
    namedTownAsProvince ||
    sameName(answer.place.city, guess.place.city) ||
    wardOfGuess(guess.place.city) ||
    km <= SAME_TOWN_KM;
  // Where the spot has no town of its own, the finest place it's in stands
  // for the town: Kuala Lumpur is a territory to OpenStreetMap, with no city
  // inside it, so "Kuala Lumpur" names it as closely as it can be named.
  // Distance alone judges the rung then.
  rung(
    "city",
    answer.place.city ?? "The town",
    sameTown,
    answer.place.city && !namedTownAsProvince ? "city" : null,
    guess.place.city ? `you said ${guess.place.city}` : undefined,
  );

  const total = checks.reduce(
    (sum, check) => sum + (check.outcome === "earned" ? check.fc : 0),
    0,
  );

  return { km, checks, total };
};

/** The most a round can pay, before any photo multiplier. */
export const MAX_PAY = Object.values(PAY).reduce((sum, fc) => sum + fc, 0);

/**
 * A round that could only find one or two photos is harder to place, so it
 * pays more: everything a guess earns is multiplied by this.
 */
export const photoMultiplier = (photos: number): number =>
  photos >= 3 ? 1 : photos === 2 ? 1.5 : 2;
