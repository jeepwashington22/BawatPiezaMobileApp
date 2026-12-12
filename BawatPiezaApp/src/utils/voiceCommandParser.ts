export type VoicePowerMode = "grid" | "battery" | "shutdown";
export type VoicePowerSource = Exclude<VoicePowerMode, "shutdown">;
export type VoiceRoomAction = "turn_on" | "turn_off";

export type VoiceRoomTarget = {
  id: string;
  name: string;
  channel?: number;
  placeType?: string;
  isOn?: boolean;
};

export type VoiceRoomControl = {
  rooms: VoiceRoomTarget[];
  turnOnRoom: (roomId: string) => void | Promise<void>;
  turnOffRoom: (roomId: string) => void | Promise<void>;
};

export type PowerManagementTab = "monitor" | "configure" | "allocation" | "override";
export type VoiceNavigationTarget =
  | "system-allocation"
  | "schedule-allocation"
  | "reports"
  | "home"
  | "energy"
  | "power-management"
  | "schedule"
  | "profile"
  | "my-account"
  | "shared-users"
  | "notifications"
  | "device"
  | "preferences"
  | "about";

export type ParsedVoiceIntent =
  | {
      type: "hardware";
      command: VoicePowerMode;
      feedback: string;
    }
  | {
      type: "available-power";
      excludedSources: VoicePowerSource[];
      feedback: string;
    }
  | {
      type: "navigate";
      target: VoiceNavigationTarget;
      tab?: PowerManagementTab;
      feedback: string;
    }
  | {
      type: "room";
      roomId: string;
      action: VoiceRoomAction;
      feedback: string;
    }
  | {
      type: "room-group";
      roomIds: string[];
      action: "turn_on";
      feedback: string;
    }
  | {
      type: "room-ambiguous";
      feedback: string;
    };

const ROOM_ON_ACTIONS = [
  "turn on",
  "switch on",
  "power on",
  "open",
  "light up",
  "activate",
  "buksan",
  "sindihan",
  "buhayin",
  "paki open",
  "pakibuksan",
  "paki buksan ang",
  "buksan mo ang",
  "i on ang",
];

const ROOM_OFF_ACTIONS = [
  "turn off",
  "switch off",
  "power off",
  "shut off",
  "deactivate",
  "close",
  "patayin ang ilaw sa",
  "papatayin ang ilaw sa",
  "pinapatay ang ilaw sa",
  "patayin ang ilaw",
  "papatayin ang",
  "pinapatay ang",
  "patayin ang",
  "papatay ang",
  "patayin mo ang",
  "patayin mo",
  "paki patayin ang",
  "paki patayin",
  "pakipatay ang",
  "pakipatay",
  "paki off ang",
  "i off ang",
  "patay ang ilaw sa",
  "patay ang ilaw",
  "patay ang",
  "patayin yung",
  "patayin mo yung",
  "paki patayin yung",
  "off ang ilaw sa",
  "off ang",
  "i off mo ang",
];

const PLACE_TYPE_ALIASES: Record<string, string[]> = {
  hallway: ["hallway", "corridor", "lobby", "pasilyo", "koridor"],
  classroom: ["classroom", "school room", "silid aralan"],
  office: ["office", "lab", "study", "opisina"],
  bedroom: ["bedroom", "dorm", "kuwarto", "kwarto", "silid tulugan"],
  dining: ["dining", "canteen", "kitchen", "cafeteria", "kusina", "kainan", "kantina"],
  sidewalk: ["sidewalk", "footpath", "bangketa", "daan"],
  campus: ["campus", "campus walkway", "kampus"],
  crosswalk: ["crosswalk", "street crossing", "tawiran"],
  terminal: ["terminal", "station", "estasyon"],
  mall: ["mall", "market", "palengke", "pamilihan"],
  gym: ["gym", "court", "covered court", "himnasyo"],
  park: ["park", "garden", "plaza", "parke", "hardin"],
  custom: ["custom", "other"],
};

const CHANNEL_NUMBER_WORDS: Record<number, string> = {
  1: "one",
  2: "two",
  3: "three",
  4: "four",
  5: "five",
  6: "six",
  7: "seven",
  8: "eight",
  9: "nine",
  10: "ten",
  11: "eleven",
  12: "twelve",
  13: "thirteen",
  14: "fourteen",
  15: "fifteen",
  16: "sixteen",
};

const FILIPINO_CHANNEL_NUMBER_WORDS: Record<number, string> = {
  1: "isa",
  2: "dalawa",
  3: "tatlo",
  4: "apat",
  5: "lima",
  6: "anim",
  7: "pito",
  8: "walo",
  9: "siyam",
  10: "sampu",
  11: "labing isa",
  12: "labindalawa",
  13: "labintatlo",
  14: "labing apat",
  15: "labinlima",
  16: "labing anim",
};

const GENERIC_ROOM_TARGETS = [
  "room",
  "bulb",
  "light",
  "ilaw",
  "kuwarto",
  "kwarto",
  "silid",
];

function normalizeSpeech(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function includesPhrase(transcript: string, phrase: string): boolean {
  const normalizedPhrase = normalizeSpeech(phrase);
  return normalizedPhrase.length > 0 && ` ${transcript} `.includes(` ${normalizedPhrase} `);
}

function includesAny(transcript: string, keywords: string[]): boolean {
  return keywords.some((keyword) => transcript.includes(keyword));
}

function roomAliases(room: VoiceRoomTarget): string[] {
  const aliases = new Set<string>();
  const name = normalizeSpeech(room.name);
  if (name) aliases.add(name);

  const placeType = normalizeSpeech(room.placeType ?? "");
  if (placeType) {
    aliases.add(placeType);
    for (const alias of PLACE_TYPE_ALIASES[placeType] ?? []) {
      aliases.add(normalizeSpeech(alias));
    }
  }

  const channel = room.channel;
  if (typeof channel === "number" && Number.isSafeInteger(channel) && channel > 0) {
    const number = String(channel);
    const numberAliases = [
      number,
      CHANNEL_NUMBER_WORDS[channel],
      FILIPINO_CHANNEL_NUMBER_WORDS[channel],
    ].filter((alias): alias is string => Boolean(alias));
    for (const numberAlias of numberAliases) {
      aliases.add(`channel ${numberAlias}`);
      aliases.add(`channel number ${numberAlias}`);
      aliases.add(`ch ${numberAlias}`);
      aliases.add(`room ${numberAlias}`);
      aliases.add(`room number ${numberAlias}`);
      aliases.add(`the ${numberAlias}`);
    }
  }

  return [...aliases];
}

export function getVoiceRoomAliases(room: VoiceRoomTarget): string[] {
  return roomAliases(room);
}

function roomAction(
  transcript: string,
): { action: VoiceRoomAction; hasTarget: boolean } | null {
  const politePrefixes = ["", "please ", "kindly ", "can you ", "could you "];
  for (const prefix of politePrefixes) {
    for (const phrase of ROOM_OFF_ACTIONS) {
      const start = `${prefix}${phrase} `;
      if (transcript.startsWith(start)) {
        return {
          action: "turn_off",
          hasTarget: transcript.slice(start.length).trim().length > 0,
        };
      }
    }
    for (const phrase of ROOM_ON_ACTIONS) {
      const start = `${prefix}${phrase} `;
      if (transcript.startsWith(start)) {
        return {
          action: "turn_on",
          hasTarget: transcript.slice(start.length).trim().length > 0,
        };
      }
    }
  }

  for (const prefix of politePrefixes) {
    for (const verb of ["turn", "switch", "power"]) {
      const start = `${prefix}${verb} `;
      if (!transcript.startsWith(start)) continue;
      if (transcript.endsWith(" off")) {
        return {
          action: "turn_off",
          hasTarget: transcript.slice(start.length, -4).trim().length > 0,
        };
      }
      if (transcript.endsWith(" on")) {
        return {
          action: "turn_on",
          hasTarget: transcript.slice(start.length, -3).trim().length > 0,
        };
      }
    }
  }
  return null;
}

function parseRoomIntent(
  normalized: string,
  rooms: readonly VoiceRoomTarget[],
): ParsedVoiceIntent | null {
  const actionMatch = roomAction(normalized);
  if (!actionMatch) return null;
  const action = actionMatch.action;

  const matchingRooms = rooms.filter((room) =>
    roomAliases(room).some((alias) => includesPhrase(normalized, alias)),
  );
  const uniqueMatches = [...new Map(matchingRooms.map((room) => [room.id, room])).values()];

  if (uniqueMatches.length === 0) {
    const genericTarget = GENERIC_ROOM_TARGETS.some((target) =>
      includesPhrase(normalized, target),
    );
    if (!genericTarget) {
      if (!actionMatch.hasTarget) return null;
      return {
        type: "room-ambiguous",
        feedback:
          "No configured room matches that name. Say its setup name or room number. / Walang kuwartong tugma sa pangalang iyon. Sabihin ang pangalan o numero ng kuwarto.",
      };
    }
    if (rooms.length !== 1) {
      return {
        type: "room-ambiguous",
        feedback:
          "Say a configured room name or room number, or say 'all rooms'. / Sabihin ang pangalan o numero ng kuwarto, o lahat ng kuwarto.",
      };
    }
    uniqueMatches.push(rooms[0]);
  }

  if (uniqueMatches.length !== 1) {
    return {
      type: "room-ambiguous",
      feedback:
        "More than one room matches. Say its setup name or room number. / Maraming kuwarto ang tugma. Sabihin ang pangalan o numero ng kuwarto.",
    };
  }

  const room = uniqueMatches[0];
  const roomName = room.name || `Channel ${room.channel ?? ""}`.trim();
  const isOn = action === "turn_on";
  return {
    type: "room",
    roomId: room.id,
    action,
    feedback:
      room.isOn === isOn
        ? isOn
          ? `${roomName} is already on. / Bukas na ang ilaw sa ${roomName}.`
          : `${roomName} is already off. / Patay na ang ilaw sa ${roomName}.`
        : isOn
          ? `Turning on ${roomName}... / Binubuksan ang ilaw sa ${roomName}...`
          : `Turning off ${roomName}... / Pinapatay ang ilaw sa ${roomName}...`,
  };
}

function parseAllRoomsIntent(
  normalized: string,
  rooms: readonly VoiceRoomTarget[],
): ParsedVoiceIntent | null {
  const actionMatch = roomAction(normalized);
  if (!actionMatch || actionMatch.action !== "turn_on") return null;

  const allRoomAliases = [
    "all rooms",
    "all the rooms",
    "all room bulbs",
    "all the room bulbs",
    "all room bulb",
    "all bulbs",
    "all the bulbs",
    "every room",
    "every room bulb",
    "lahat ng kuwarto",
    "lahat ng kwarto",
    "lahat ng room",
    "lahat ng ilaw",
    "lahat ng mga ilaw",
    "lahat ng bombilya",
    "lahat ng mga bombilya",
    "all rooms on",
    "all room on",
  ];
  const bothRoomAliases = [
    "both rooms",
    "both the rooms",
    "both room",
    "both room bulbs",
    "both bulbs",
    "both lights",
    "both the lights",
    "the two rooms",
    "the two room bulbs",
    "two rooms",
    "two room bulbs",
    "two bulbs",
    "parehong kuwarto",
    "parehong kwarto",
    "parehong room",
    "parehong ilaw",
    "dalawang kuwarto",
    "dalawang kwarto",
    "dalawang ilaw",
    "dalawang room",
  ];
  const targetsAllRooms = matchesAnyPhrase(normalized, allRoomAliases);
  const targetsBothRooms = matchesAnyPhrase(normalized, bothRoomAliases);
  if (!targetsAllRooms && !targetsBothRooms) return null;

  const roomIds = [...new Set(rooms.map((room) => room.id))];
  if (roomIds.length === 0) {
    return {
      type: "room-ambiguous",
      feedback:
        "No configured rooms are available to turn on. / Walang naka-configure na kuwartong bubuksan.",
    };
  }
  if (targetsBothRooms && !targetsAllRooms && roomIds.length !== 2) {
    return {
      type: "room-ambiguous",
      feedback:
        roomIds.length > 2
          ? "There are more than two configured rooms. Say 'all rooms' or name the rooms you want. / Mahigit dalawang kuwarto ang naka-configure. Sabihin ang 'all rooms' o pangalanan ang mga kuwarto."
          : "Both rooms requires exactly two configured rooms. / Kailangan ng eksaktong dalawang naka-configure na kuwarto.",
    };
  }

  return {
    type: "room-group",
    roomIds,
    action: "turn_on",
    feedback: targetsAllRooms
      ? `Turning on all ${roomIds.length} configured rooms... / Bubuksan ang lahat ng ${roomIds.length} naka-configure na kuwarto...`
      : "Turning on both configured rooms... / Bubuksan ang parehong naka-configure na kuwarto...",
  };
}

function parseRoomCountAmbiguity(
  normalized: string,
): ParsedVoiceIntent | null {
  const actionMatch = roomAction(normalized);
  if (!actionMatch || actionMatch.action !== "turn_on") return null;

  if (
    !matchesAnyPhrase(normalized, [
      "two rooms",
      "two room bulbs",
      "two bulbs",
      "the two rooms",
      "the two room bulbs",
      "dalawang kuwarto",
      "dalawang kwarto",
      "dalawang ilaw",
    ])
  ) {
    return null;
  }

  return {
    type: "room-ambiguous",
    feedback:
      "To target channel 2, say 'room two'. For every configured room, say 'all rooms'. / Para piliin ang channel 2, sabihin ang 'room two'. Para sa lahat, sabihin ang 'all rooms'.",
  };
}

function getNegatedPowerSources(normalized: string): VoicePowerSource[] {
  const words = normalized.split(" ");
  const excluded = new Set<VoicePowerSource>();
  const negativePrefixes = [
    ["don", "t", "use"],
    ["dont", "use"],
    ["do", "not", "use"],
    ["not", "use"],
    ["never", "use"],
    ["don", "t", "switch", "to"],
    ["do", "not", "switch", "to"],
    ["don", "t", "go", "to"],
    ["do", "not", "go", "to"],
    ["don", "t", "choose"],
    ["do", "not", "choose"],
    ["don", "t", "pick"],
    ["do", "not", "pick"],
    ["don", "t", "select"],
    ["do", "not", "select"],
    ["don", "t", "want", "to", "use"],
    ["do", "not", "want", "to", "use"],
    ["avoid"],
    ["without"],
    ["no"],
    ["not"],
    ["huwag", "gumamit", "ng"],
    ["wag", "gumamit", "ng"],
    ["huwag", "gamitin", "ang"],
    ["wag", "gamitin", "ang"],
    ["hindi", "gumamit", "ng"],
    ["hindi", "gamitin", "ang"],
    ["huwag", "lumipat", "sa"],
    ["wag", "lumipat", "sa"],
    ["huwag", "piliin", "ang"],
    ["wag", "piliin", "ang"],
    ["iwasan", "ang"],
    ["ayaw", "gumamit", "ng"],
    ["ayaw", "gamitin", "ang"],
    ["ayaw", "ko", "ng"],
    ["ayaw", "ng"],
  ];
  const articles = new Set([
    "the",
    "a",
    "an",
    "ang",
    "ng",
    "na",
    "using",
    "use",
    "to",
    "paggamit",
    "gamitin",
    "gumamit",
  ]);
  const conjunctions = new Set(["or", "and", "o", "at", "pati"]);
  const sourceAt = (index: number): { source: VoicePowerSource; next: number } | null => {
    const word = words[index];
    if (["grid", "meralco", "kuryente", "kuryent"].includes(word)) {
      return { source: "grid", next: index + 1 };
    }
    if (["battery", "baterya"].includes(word)) {
      return { source: "battery", next: index + 1 };
    }
    return null;
  };
  const skipArticles = (index: number) => {
    let next = index;
    while (articles.has(words[next])) next += 1;
    return next;
  };

  for (let index = 0; index < words.length; index += 1) {
    for (const prefix of negativePrefixes) {
      if (!prefix.every((word, offset) => words[index + offset] === word)) {
        continue;
      }

      let sourceIndex = skipArticles(index + prefix.length);
      let match = sourceAt(sourceIndex);
      if (!match) continue;
      excluded.add(match.source);
      sourceIndex = match.next;

      while (conjunctions.has(words[sourceIndex])) {
        sourceIndex = skipArticles(sourceIndex + 1);
        match = sourceAt(sourceIndex);
        if (!match) break;
        excluded.add(match.source);
        sourceIndex = match.next;
      }
    }
  }

  for (let index = 0; index < words.length; index += 1) {
    const match = sourceAt(index);
    if (!match) continue;
    const following = words.slice(match.next, match.next + 5);
    const unavailable =
      following.some((word) =>
        ["unavailable", "offline", "down", "out", "empty", "depleted", "low", "ubos"].includes(word),
      ) ||
      following.some((word, offset) =>
        (word === "not" && following[offset + 1] === "available") ||
        (word === "hindi" &&
          ["available", "gumagana"].includes(following[offset + 1])) ||
        ["wala", "walang"].includes(word),
      );
    if (unavailable) excluded.add(match.source);
  }

  return [...excluded];
}

function isReportNavigationRequest(normalized: string): boolean {
  return isDirectNavigationRequest(normalized, [
    "reports",
    "report",
    "energy reports",
    "energy report",
    "bill reports",
    "billing reports",
    "my reports",
  ]);
}

function isDatabaseInformationRequest(normalized: string): boolean {
  const databaseTopics = [
    "bawatpieza", "piezii", "app", "energy", "power source", "power generated", "footsteps", "steps", "savings", "saved", "bill",
    "billing", "consumption", "usage", "kwh", "grid", "battery", "baterya",
    "hub", "device", "status", "firmware", "mqtt", "telemetry", "payload",
    "tile", "tiles", "health", "forecast", "prediction",
    "recommendation", "utility", "provider", "rate", "notification", "alert",
    "load", "weather", "rain", "temperature", "humidity", "wind", "hot", "cold",
    "heat", "access", "permission", "account", "profile", "role", "owner",
    "shared", "invite", "report", "history", "schedule", "allocation", "setup", "pairing", "connect",
    "connection", "offline", "troubleshoot", "update", "announcement", "version",
    "kuryente", "natipid", "konsumo", "bayad", "abiso", "panahon", "ulan",
    "uulan", "maulan", "temperatura", "mahangin", "bagyo", "mainit", "malamig",
  ];
  const questionCues = [
    "what", "how much", "how many", "how is", "how are", "when", "where",
    "which", "who", "is my", "are my", "do i", "does my", "did i",
    "can you tell", "tell me", "show me", "explain", "help me",
    "check my", "magkano", "ano", "ilan", "kamusta", "kailan", "saan",
    "sabihin mo", "ipakita",
  ];
  const dataCues = [
    "how much", "how many", "magkano", "ilan", "count", "status", "level", "percentage", "percent", "health", "forecast",
    "prediction", "recommendation", "provider", "rate", "notification",
    "alert", "savings", "saved", "natipid", "bill", "consumption", "konsumo", "usage", "kwh",
    "footsteps", "steps", "total", "amount", "cost", "today", "daily",
    "current", "this month", "last month", "weather", "rain", "temperature",
    "humidity", "wind", "hot", "cold", "heat", "access", "permission",
    "role", "owner", "shared", "invite", "firmware", "mqtt", "telemetry",
    "payload", "control", "account", "report", "history", "schedule", "allocation", "setup",
    "pairing", "connect", "connection", "offline", "troubleshoot", "update",
    "announcement", "version", "panahon", "ulan", "uulan", "mainit", "malamig",
  ];
  const appKnowledgeCues = [
    "what is", "what does", "how does", "how to", "how do i",
    "tell me about", "explain", "help me understand", "faq",
  ];
  const directAction =
    /^(?:please\s+)?(?:switch|use|turn|open|go|navigate|start|stop|set|enable|disable|shutdown|shut down|buksan|lumipat|gamitin|patayin)\b/.test(normalized) ||
    /^(?:can you|can i|please)\s+(?:switch|use|turn|open|go|navigate|start|stop|set|enable|disable)\b/.test(normalized);
  const mentionsDatabaseTopic = databaseTopics.some((topic) =>
    includesPhrase(normalized, topic),
  );
  const asksForData = questionCues.some((cue) => includesPhrase(normalized, cue));
  const specifiesData = dataCues.some((cue) => includesPhrase(normalized, cue));
  const asksAboutApp = appKnowledgeCues.some((cue) =>
    includesPhrase(normalized, cue),
  );
  const personalContext = [
    "my", "our", "me", "i have", "do i", "this hub", "the hub",
  ].some((cue) => includesPhrase(normalized, cue));

  return (
    mentionsDatabaseTopic &&
    !directAction &&
    (specifiesData || (asksForData && personalContext) || asksAboutApp)
  );
}

function isAvailablePowerRequest(normalized: string): boolean {
  const mentionsGrid = includesAny(normalized, [
    "grid",
    "meralco",
    "kuryente",
    "kuryent",
  ]);
  const mentionsBattery = includesAny(normalized, ["battery", "baterya"]);
  const explicitAvailableSourceRequest = includesAny(normalized, [
    "available power source",
    "available source",
    "whichever power source",
    "choose the available power",
    "use the available power",
    "gamitin ang available na power",
    "available na source",
  ]);
  const requestsFallback = includesAny(normalized, [
    "dont use",
    "don t use",
    "do not use",
    "if unavailable",
    "if not available",
    "when unavailable",
    "unavailable",
    "not available",
    "else",
    "if not",
    "when not",
    "whichever",
    "otherwise",
    "neither",
    "both unavailable",
    "if both are unavailable",
    "no grid",
    "grid first",
    "grid then battery",
    "grid muna",
    "then battery",
    "muna saka baterya",
    "kung walang",
    "kapag walang",
    "kung wala",
    "kapag wala",
    "huwag gumamit",
    "wag gumamit",
    "huwag gamitin",
    "wag gamitin",
    "kung hindi available",
    "kapag hindi available",
    "hindi available",
    "parehong wala",
    "walang grid",
  ]);
  return (
    explicitAvailableSourceRequest ||
    (mentionsGrid && mentionsBattery && requestsFallback)
  );
}

function matchesAnyPhrase(normalized: string, phrases: string[]): boolean {
  return phrases.some((phrase) => includesPhrase(normalized, phrase));
}

const NAVIGATION_PREFIXES = [
  "open ",
  "go to ",
  "navigate to ",
  "show ",
  "show me ",
  "take me to ",
  "switch to ",
  "pumunta sa ",
  "buksan ang ",
];

function isDirectNavigationRequest(
  normalized: string,
  aliases: string[],
): boolean {
  return aliases.some((alias) => {
    if (normalized === alias) return true;
    return NAVIGATION_PREFIXES.some((prefix) => {
      const request = `${prefix}${alias}`;
      const requestWithArticle = `${prefix}the ${alias}`;
      return [
        request,
        `${request} page`,
        `${request} screen`,
        requestWithArticle,
        `${requestWithArticle} page`,
        `${requestWithArticle} screen`,
      ].includes(normalized);
    });
  });
}

function parsePowerManagementTabIntent(
  normalized: string,
): ParsedVoiceIntent | null {
  const tabRequests: {
    tab: PowerManagementTab;
    phrases: string[];
  }[] = [
    {
      tab: "monitor",
      phrases: [
        "monitor",
        "monitor tab",
        "power monitor",
        "power management monitor",
        "open monitor",
        "go to monitor",
        "show monitor",
      ],
    },
    {
      tab: "configure",
      phrases: [
        "configure",
        "configuration",
        "configure tab",
        "configuration tab",
        "power management configure",
        "power management configuration",
        "open configure",
        "open configuration",
        "go to configure",
        "go to configuration",
        "show configure",
      ],
    },
    {
      tab: "allocation",
      phrases: [
        "allocation tab",
        "alokasyon tab",
        "power management allocation",
        "power allocation tab",
        "open allocation tab",
        "go to allocation tab",
        "show allocation tab",
      ],
    },
    {
      tab: "override",
      phrases: [
        "override",
        "override tab",
        "quick override",
        "quick overrides",
        "power management override",
        "open override",
        "go to override",
        "show override",
      ],
    },
  ];

  const match = tabRequests.find((request) =>
    request.phrases.some((phrase) => {
      if (normalized === phrase) return true;
      const explicitTabPhrase =
        phrase.endsWith(" tab") ||
        phrase.startsWith("power ") ||
        phrase.startsWith("quick ");
      return explicitTabPhrase && includesPhrase(normalized, phrase);
    }),
  );
  if (!match) return null;

  return {
    type: "navigate",
    target: "power-management",
    tab: match.tab,
    feedback: `Opening Power Management ${match.tab}... / Binubuksan ang ${match.tab} ng Power Management...`,
  };
}

function parsePageNavigationIntent(
  normalized: string,
): ParsedVoiceIntent | null {
  if (
    isDirectNavigationRequest(normalized, [
      "power management",
      "power management page",
      "power page",
      "pamamahala ng kuryente",
    ])
  ) {
    return {
      type: "navigate",
      target: "power-management",
      tab: "monitor",
      feedback: "Opening Power Management... / Binubuksan ang Power Management...",
    };
  }

  const pageRequests: {
    target: Exclude<VoiceNavigationTarget, "system-allocation" | "schedule-allocation" | "reports" | "power-management">;
    aliases: string[];
    feedback: string;
  }[] = [
    {
      target: "home",
      aliases: ["home", "dashboard", "bahay", "home page", "dashboard page"],
      feedback: "Opening Home... / Binubuksan ang Home...",
    },
    {
      target: "energy",
      aliases: ["energy", "energy page", "enerhiya"],
      feedback: "Opening Energy... / Binubuksan ang Energy...",
    },
    {
      target: "schedule",
      aliases: ["schedule page", "schedule screen", "iskedyul page"],
      feedback: "Opening Schedule... / Binubuksan ang Schedule...",
    },
    {
      target: "profile",
      aliases: ["profile", "my profile", "profile ko", "profile page"],
      feedback: "Opening Profile... / Binubuksan ang Profile...",
    },
    {
      target: "my-account",
      aliases: ["my account", "account ko", "account settings", "edit profile", "aking account"],
      feedback: "Opening My Account... / Binubuksan ang My Account...",
    },
    {
      target: "shared-users",
      aliases: ["shared users", "shared user", "mga user", "accounts", "manage users"],
      feedback: "Opening Shared Users... / Binubuksan ang Shared Users...",
    },
    {
      target: "notifications",
      aliases: ["notifications", "notification page", "alerts", "abiso", "mga abiso"],
      feedback: "Opening Notifications... / Binubuksan ang Notifications...",
    },
    {
      target: "device",
      aliases: ["device", "device setup", "hub", "hub setup", "hub page", "aparato"],
      feedback: "Opening Device... / Binubuksan ang Device...",
    },
    {
      target: "preferences",
      aliases: ["preferences", "settings", "mga setting", "preferences page"],
      feedback: "Opening Preferences... / Binubuksan ang Preferences...",
    },
    {
      target: "about",
      aliases: ["about", "about page", "help about", "tungkol sa"],
      feedback: "Opening About... / Binubuksan ang About...",
    },
  ];

  const isDirectSchedulePageRequest =
    matchesAnyPhrase(normalized, [
      "schedule page",
      "schedule screen",
      "iskedyul page",
    ]) ||
    (normalized !== "schedule" &&
      normalized !== "iskedyul" &&
      isDirectNavigationRequest(normalized, ["schedule", "iskedyul"]));

  if (isDirectSchedulePageRequest) {
    return {
      type: "navigate",
      target: "schedule",
      feedback: "Opening Schedule... / Binubuksan ang Schedule...",
    };
  }

  const accountRequest = pageRequests.find(
    ({ target, aliases }) =>
      target === "my-account" && isDirectNavigationRequest(normalized, aliases),
  );
  const pageRequest = pageRequests.find(({ target, aliases }) => {
    if (target === "schedule") return false;
    if (target === "profile" && accountRequest) return false;
    return isDirectNavigationRequest(normalized, aliases);
  });
  const selectedRequest = accountRequest ?? pageRequest;
  if (!selectedRequest) return null;

  return {
    type: "navigate",
    target: selectedRequest.target,
    feedback: selectedRequest.feedback,
  };
}

export function parseVoiceIntent(
  transcript: string,
  rooms: readonly VoiceRoomTarget[] = [],
): ParsedVoiceIntent | null {
  const normalized = normalizeSpeech(transcript);

  if (!normalized) return null;

  if (isReportNavigationRequest(normalized)) {
    return {
      type: "navigate",
      target: "reports",
      feedback: "Opening Energy Reports... / Binubuksan ang mga ulat sa enerhiya...",
    };
  }

  if (isDatabaseInformationRequest(normalized)) return null;

  const powerManagementTabIntent = parsePowerManagementTabIntent(normalized);
  if (powerManagementTabIntent) return powerManagementTabIntent;

  if (
    matchesAnyPhrase(normalized, [
      "start schedule",
      "set schedule",
      "schedule allocation",
      "allocation schedule",
      "simulan ang iskedyul",
      "mag schedule",
      "mag iskedyul",
    ])
  ) {
    return {
      type: "navigate",
      target: "schedule-allocation",
      feedback: "Opening Schedule Allocation... / Binubuksan ang iskedyul...",
    };
  }

  const pageNavigationIntent = parsePageNavigationIntent(normalized);
  if (pageNavigationIntent) return pageNavigationIntent;

  if (
    includesAny(normalized, [
      "schedule",
      "iskedyul",
    ])
  ) {
    return {
      type: "navigate",
      target: "schedule-allocation",
      feedback: "Opening Schedule Allocation... / Binubuksan ang iskedyul...",
    };
  }

  if (includesAny(normalized, ["allocat", "alokasyon"])) {
    return {
      type: "navigate",
      target: "system-allocation",
      feedback: "Opening System Allocation... / Binubuksan ang alokasyon...",
    };
  }

  const roomGroupIntent = parseAllRoomsIntent(normalized, rooms);
  if (roomGroupIntent) return roomGroupIntent;

  const roomCountAmbiguity = parseRoomCountAmbiguity(normalized);
  if (roomCountAmbiguity) return roomCountAmbiguity;

  const roomIntent = parseRoomIntent(normalized, rooms);
  if (roomIntent) return roomIntent;

  const excludedSources = getNegatedPowerSources(normalized);
  if (excludedSources.length > 0) {
    const feedback =
      excludedSources.length === 2
        ? "Avoiding Grid and Battery; requesting Shutdown... / Iiwasan ang Grid at Baterya; hihiling ng Shutdown..."
        : excludedSources[0] === "grid"
          ? "Skipping Grid; using Battery if available, otherwise Shutdown... / Hindi gagamit ng Grid; Baterya kung available, kung hindi ay Shutdown..."
          : "Skipping Battery; using Grid if available, otherwise Shutdown... / Hindi gagamit ng Baterya; Grid kung available, kung hindi ay Shutdown...";
    return {
      type: "available-power",
      excludedSources,
      feedback,
    };
  }

  if (isAvailablePowerRequest(normalized)) {
    return {
      type: "available-power",
      excludedSources: [],
      feedback:
        "Checking Grid first, then Battery, then Shutdown if neither is available... / Susuriin muna ang Grid, saka ang Baterya, at magshu-shutdown kung parehong hindi available...",
    };
  }

  if (
    includesAny(normalized, [
      "shutdown",
      "shut down",
      "turn off",
      "papatay",
      "patayin",
      "patay",
    ])
  ) {
    return {
      type: "hardware",
      command: "shutdown",
      feedback: "Shutting down power... / Pinapatay ang power...",
    };
  }

  if (includesAny(normalized, ["battery", "baterya"])) {
    return {
      type: "hardware",
      command: "battery",
      feedback: "Switching to battery... / Lumilipat sa baterya...",
    };
  }

  if (
    includesAny(normalized, [
      "grid",
      "meralco",
      "gumamit ng kuryente",
      "gumamit ng kuryent",
      "lipat sa kuryente",
      "kuryente",
      "kuryent",
    ])
  ) {
    return {
      type: "hardware",
      command: "grid",
      feedback: "Switching to Grid... / Lilipat sa kuryente...",
    };
  }

  return null;
}
