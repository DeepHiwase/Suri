import type { LeadStage } from "@suri/shared";

export interface PostCallIntelligence {
  summary: string;
  sentiment: "positive" | "neutral" | "negative";
  leadStage: LeadStage;
  interestedCarModels: string[];
  statedBudget: string | null;
  purchaseTimeline: string | null;
  exchangeInterested: boolean;
  financeInterested: boolean;
  nextAction: string;
  needsFollowUp: boolean;
}

export function extractPostCallHeuristic(
  transcript: string,
  knownCarModels: string[] = [],
): PostCallIntelligence {
  const lower = transcript.toLowerCase();

  const matchedCars = knownCarModels.filter((car) => lower.includes(car.toLowerCase()));
  const fallbackCarMatches = [
    "kushaq",
    "slavia",
    "kylaq",
    "kodiaq",
    "creta",
    "i20",
    "verna",
  ].filter((token) => lower.includes(token));
  const interestedCarModels =
    matchedCars.length > 0
      ? matchedCars
      : fallbackCarMatches.map((c) => c.charAt(0).toUpperCase() + c.slice(1));

  const budgetMatch = transcript.match(/(\d+(?:\.\d+)?\s*(?:lakh|lakhs|cr|crore|l))/i);
  const statedBudget = budgetMatch ? budgetMatch[1]! : null;

  const exchangeInterested = /exchange|old car|trade[- ]?in/i.test(lower);
  const financeInterested = /emi|loan|finance|down\s*payment/i.test(lower);

  const negative = /angry|frustrated|terrible|cancel|not interested|stop calling/i.test(lower);
  const positive = /book|test drive|confirm|excited|ready|this week|tomorrow/i.test(lower);
  const sentiment = negative ? "negative" : positive ? "positive" : "neutral";

  let leadStage: LeadStage = "WARM";
  if (/book|test drive|this week|tomorrow|ready to buy|final/i.test(lower)) {
    leadStage = "HOT";
  } else if (/not interested|just checking|maybe next year|cancel/i.test(lower)) {
    leadStage = "COLD";
  }

  let purchaseTimeline: string | null = null;
  if (/this week|tomorrow|today/i.test(lower)) purchaseTimeline = "Immediate (< 2 weeks)";
  else if (/this month/i.test(lower)) purchaseTimeline = "Within 1 month";
  else if (/next month/i.test(lower)) purchaseTimeline = "1-2 months";

  const needsFollowUp =
    /call back|callback|call me later|think about|check with family|send details/i.test(lower) ||
    (!/booked|confirmed/i.test(lower) && leadStage !== "COLD");

  const nextAction = needsFollowUp
    ? "Schedule outbound follow-up call with offer & slot details"
    : leadStage === "HOT"
      ? "Prepare showroom test-drive vehicle and sales executive"
      : "No immediate action required";

  const snippet = transcript.trim().slice(0, 220);
  const summary = snippet
    ? `Customer discussed ${interestedCarModels.join(", ") || "dealership vehicles"}. Stage: ${leadStage}. Transcript snippet: "${snippet}"`
    : `Call recorded (${leadStage} lead).`;

  return {
    summary,
    sentiment,
    leadStage,
    interestedCarModels,
    statedBudget,
    purchaseTimeline,
    exchangeInterested,
    financeInterested,
    nextAction,
    needsFollowUp,
  };
}

export async function extractPostCallIntelligence(
  transcript: string,
  knownCarModels: string[] = [],
  geminiApiKey = process.env.GEMINI_API_KEY,
): Promise<PostCallIntelligence> {
  if (!geminiApiKey || !transcript.trim()) {
    return extractPostCallHeuristic(transcript, knownCarModels);
  }

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(geminiApiKey)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Extract dealership CRM JSON from this call transcript. Known cars: ${knownCarModels.join(", ")}.
Return strict JSON with keys: summary, sentiment (positive|neutral|negative), leadStage (HOT|WARM|COLD), interestedCarModels (string[]), statedBudget (string|null), purchaseTimeline (string|null), exchangeInterested (boolean), financeInterested (boolean), nextAction (string), needsFollowUp (boolean).
Transcript:\n${transcript}`,
                },
              ],
            },
          ],
          generationConfig: { responseMimeType: "application/json" },
        }),
        signal: AbortSignal.timeout(8000),
      },
    );

    if (!res.ok) {
      return extractPostCallHeuristic(transcript, knownCarModels);
    }

    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) return extractPostCallHeuristic(transcript, knownCarModels);
    const parsed = JSON.parse(text) as Partial<PostCallIntelligence>;
    const fallback = extractPostCallHeuristic(transcript, knownCarModels);

    return {
      summary: parsed.summary ?? fallback.summary,
      sentiment: parsed.sentiment ?? fallback.sentiment,
      leadStage: parsed.leadStage ?? fallback.leadStage,
      interestedCarModels: Array.isArray(parsed.interestedCarModels)
        ? parsed.interestedCarModels
        : fallback.interestedCarModels,
      statedBudget: parsed.statedBudget ?? fallback.statedBudget,
      purchaseTimeline: parsed.purchaseTimeline ?? fallback.purchaseTimeline,
      exchangeInterested: parsed.exchangeInterested ?? fallback.exchangeInterested,
      financeInterested: parsed.financeInterested ?? fallback.financeInterested,
      nextAction: parsed.nextAction ?? fallback.nextAction,
      needsFollowUp: parsed.needsFollowUp ?? fallback.needsFollowUp,
    };
  } catch {
    return extractPostCallHeuristic(transcript, knownCarModels);
  }
}
