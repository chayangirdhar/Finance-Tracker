// Supabase Edge Function: quick-expense
// Handles both GET (fetch options) and POST (log expense)
// Triggered by Apple Shortcuts (Form mode, Voice mode) or any REST client
//
// Deploy: npx supabase functions deploy quick-expense --no-verify-jwt
// Secret: npx supabase secrets set QUICK_EXPENSE_API_KEY="your-secret-here"

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// ─── Types ───────────────────────────────────────────────────────────────────

interface Category {
  id: number;
  name: string;
  type: string;
}

interface Subcategory {
  id: number;
  category_id: number;
  name: string;
}

interface Account {
  id: number;
  name: string;
  type?: string;
  is_salary_default: boolean;
}

interface ParsedExpense {
  amount: number;
  category_id: number;
  category_name: string;
  subcategory_id: number | null;
  account_id: number | null;
  payment_method: string;
  credit_card_id: number | null;
  notes: string | null;
}

// ─── Keyword → Category mapping for Voice Mode ───────────────────────────────
// Keys are lowercase keywords; values are substrings of your DB category names.
// Add more keywords here as needed.

const KEYWORD_MAP: Record<string, string> = {
  // Food & Dining
  food: "Food & Dining",
  dining: "Food & Dining",
  restaurant: "Food & Dining",
  swiggy: "Food & Dining",
  zomato: "Food & Dining",
  cafe: "Food & Dining",
  coffee: "Food & Dining",
  lunch: "Food & Dining",
  dinner: "Food & Dining",
  breakfast: "Food & Dining",
  eat: "Food & Dining",
  hotel: "Food & Dining",

  // Transport & Fuel
  fuel: "Transport & Fuel",
  transport: "Transport & Fuel",
  cab: "Transport & Fuel",
  auto: "Transport & Fuel",
  uber: "Transport & Fuel",
  ola: "Transport & Fuel",
  metro: "Transport & Fuel",
  bus: "Transport & Fuel",
  petrol: "Transport & Fuel",
  diesel: "Transport & Fuel",
  parking: "Transport & Fuel",
  rapido: "Transport & Fuel",

  // Groceries
  grocery: "Groceries",
  groceries: "Groceries",
  vegetable: "Groceries",
  vegetables: "Groceries",
  fruit: "Groceries",
  dairy: "Groceries",
  bigbasket: "Groceries",
  blinkit: "Groceries",
  zepto: "Groceries",
  kirana: "Groceries",
  supermarket: "Groceries",
  dmart: "Groceries",

  // Fixed Bills
  bill: "Fixed Bills",
  bills: "Fixed Bills",
  rent: "Fixed Bills",
  electricity: "Fixed Bills",
  wifi: "Fixed Bills",
  internet: "Fixed Bills",
  mobile: "Fixed Bills",
  recharge: "Fixed Bills",
  insurance: "Fixed Bills",
  gym: "Fixed Bills",
  emi: "Fixed Bills",
  subscription: "Fixed Bills",

  // Shopping & Clothing
  shopping: "Shopping & Clothing",
  clothes: "Shopping & Clothing",
  clothing: "Shopping & Clothing",
  amazon: "Shopping & Clothing",
  flipkart: "Shopping & Clothing",
  myntra: "Shopping & Clothing",
  electronics: "Shopping & Clothing",
  shoes: "Shopping & Clothing",
  shirt: "Shopping & Clothing",

  // Entertainment & OTT
  entertainment: "Entertainment & OTT",
  movie: "Entertainment & OTT",
  movies: "Entertainment & OTT",
  netflix: "Entertainment & OTT",
  hotstar: "Entertainment & OTT",
  prime: "Entertainment & OTT",
  gaming: "Entertainment & OTT",
  game: "Entertainment & OTT",
  concert: "Entertainment & OTT",
  event: "Entertainment & OTT",

  // Investment
  invest: "Investment",
  investment: "Investment",
  sip: "Investment",
  mutual: "Investment",
  fund: "Investment",
  stock: "Investment",
  stocks: "Investment",
  ppf: "Investment",
  nps: "Investment",
  fd: "Investment",
  gold: "Investment",

  // Miscellaneous
  medical: "Miscellaneous",
  medicine: "Miscellaneous",
  doctor: "Miscellaneous",
  hospital: "Miscellaneous",
  education: "Miscellaneous",
  gift: "Miscellaneous",
  gifts: "Miscellaneous",
  charity: "Miscellaneous",
  misc: "Miscellaneous",
  other: "Miscellaneous",
};

// ─── CORS headers ─────────────────────────────────────────────────────────────

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "x-api-key, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

// Categories excluded from quick-add (need extra fields in full web app)
const EXCLUDED_CATEGORIES = ["Added to Savings", "Credit Card Payment"];

// Payment methods per account type / flag
function guessPaymentMethod(account: Account): string {
  if (account.is_salary_default) return "Salary Account";
  const lowerName = account.name.toLowerCase();
  const lowerType = (account.type || "").toLowerCase();
  if (lowerName.includes("salary") || lowerType.includes("salary")) return "Salary Account";
  return "Savings Account";
}

// ─── Voice Input Parser ───────────────────────────────────────────────────────

function parseVoiceInput(
  input: string,
  categories: Category[],
  accounts: Account[]
): {
  amount: number | null;
  categoryName: string | null;
  accountName: string | null;
  notes: string | null;
} {
  const tokens = input.trim().toLowerCase().split(/\s+/);
  const usedTokenIndices = new Set<number>();

  // Step 1: Extract the first numeric token as amount
  let amount: number | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const num = parseFloat(tokens[i].replace(/[₹,]/g, ""));
    if (!isNaN(num) && num > 0) {
      amount = num;
      usedTokenIndices.add(i);
      break;
    }
  }

  // Step 2: Match a category via keyword map
  let categoryName: string | null = null;
  for (let i = 0; i < tokens.length; i++) {
    if (usedTokenIndices.has(i)) continue;
    const mapped = KEYWORD_MAP[tokens[i]];
    if (mapped) {
      // Confirm the mapped name exists in our actual DB categories
      const dbMatch = categories.find(
        (c) => c.name.toLowerCase() === mapped.toLowerCase()
      );
      if (dbMatch) {
        categoryName = dbMatch.name;
        usedTokenIndices.add(i);
        break;
      }
    }
  }

  // Step 3: Fuzzy-match an account name from remaining tokens
  let accountName: string | null = null;
  const accountKeywords: Record<string, string> = {};
  for (const acc of accounts) {
    // Map each word of the account name as a keyword
    for (const word of acc.name.toLowerCase().split(/\s+/)) {
      if (word.length > 2) accountKeywords[word] = acc.name;
    }
  }
  for (let i = 0; i < tokens.length; i++) {
    if (usedTokenIndices.has(i)) continue;
    if (accountKeywords[tokens[i]]) {
      accountName = accountKeywords[tokens[i]];
      usedTokenIndices.add(i);
      break;
    }
  }

  // Step 4: Remaining tokens → notes
  const noteTokens = tokens
    .filter((_, i) => !usedTokenIndices.has(i))
    .join(" ");
  const notes = noteTokens.length > 0 ? noteTokens : null;

  return { amount, categoryName, accountName, notes };
}

// ─── Main Handler ─────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: CORS_HEADERS });
  }

  // ── API Key Auth (fail-closed: secret must be set) ────────────────────────
  const expectedKey = Deno.env.get("QUICK_EXPENSE_API_KEY");
  const providedKey = req.headers.get("x-api-key");

  if (!expectedKey || providedKey !== expectedKey) {
    return json({ success: false, error: "Unauthorized" }, 401);
  }

  // ── Supabase client (service role — bypasses RLS) ─────────────────────────
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  // ════════════════════════════════════════════════════════════════════════════
  // GET /quick-expense — Fetch categories map (with subcategories) & accounts
  // ════════════════════════════════════════════════════════════════════════════
  if (req.method === "GET") {
    const [catRes, subRes, accRes] = await Promise.all([
      supabase.from("categories").select("id, name, type").order("id"),
      supabase.from("subcategories").select("id, category_id, name").order("id"),
      supabase.from("accounts").select("id, name, type, is_salary_default").order("id"),
    ]);

    if (catRes.error) return json({ success: false, error: catRes.error.message }, 500);
    if (subRes.error) return json({ success: false, error: subRes.error.message }, 500);
    if (accRes.error) return json({ success: false, error: accRes.error.message }, 500);

    const allSubcategories = subRes.data as Subcategory[];

    // Build { "Main Category": ["Subcategory 1", "Subcategory 2", ...] }
    const categoriesMap: Record<string, string[]> = {};
    for (const cat of catRes.data as Category[]) {
      if (EXCLUDED_CATEGORIES.includes(cat.name)) continue;
      categoriesMap[cat.name] = allSubcategories
        .filter((s) => s.category_id === cat.id)
        .map((s) => s.name);
    }

    const accounts = (accRes.data as Account[]).map((a) => a.name);

    return json({
      success: true,
      categories: categoriesMap,
      accounts,
    });
  }

  // ════════════════════════════════════════════════════════════════════════════
  // POST /quick-expense — Log an expense
  // ════════════════════════════════════════════════════════════════════════════
  if (req.method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json({ success: false, error: "Invalid JSON body" }, 400);
    }

    // Fetch reference data from DB (always fresh — source of truth)
    const [catRes, subRes, accRes] = await Promise.all([
      supabase.from("categories").select("id, name, type").order("id"),
      supabase.from("subcategories").select("id, category_id, name").order("id"),
      supabase.from("accounts").select("id, name, type, is_salary_default").order("id"),
    ]);

    if (catRes.error) return json({ success: false, error: catRes.error.message }, 500);
    if (subRes.error) return json({ success: false, error: subRes.error.message }, 500);
    if (accRes.error) return json({ success: false, error: accRes.error.message }, 500);

    const allCategories = catRes.data as Category[];
    const allSubcategories = subRes.data as Subcategory[];
    const allAccounts = accRes.data as Account[];
    const validCategories = allCategories.filter(
      (c) => !EXCLUDED_CATEGORIES.includes(c.name)
    );

    let amount: number | null = null;
    let categoryName: string | null = null;
    let subcategoryName: string | null = null;
    let accountName: string | null = null;
    let notes: string | null = null;

    // ── Voice Mode ──────────────────────────────────────────────────────────
    if (body.voice_input && typeof body.voice_input === "string") {
      const parsed = parseVoiceInput(body.voice_input, validCategories, allAccounts);
      amount = parsed.amount;
      categoryName = parsed.categoryName;
      accountName = parsed.accountName;
      notes = parsed.notes;

      if (!amount) {
        return json({
          success: false,
          error: "Could not extract an amount from voice input",
          hint: 'Say something like: "500 food swiggy" or "1200 rent"',
        }, 400);
      }

      if (!categoryName) {
        return json({
          success: false,
          error: "Could not determine category from voice input",
          hint: 'Try: "500 food lunch" or "200 fuel petrol"',
          available_categories: validCategories.map((c) => c.name),
        }, 400);
      }

    // ── Form / REST API Mode ────────────────────────────────────────────────
    } else {
      amount = typeof body.amount === "number" ? body.amount : parseFloat(String(body.amount));
      categoryName = typeof body.category === "string" ? body.category.trim() : null;
      subcategoryName = typeof body.subcategory === "string" ? body.subcategory.trim() || null : null;
      accountName = typeof body.account === "string" ? body.account.trim() : null;
      notes = typeof body.notes === "string" ? body.notes.trim() || null : null;

      if (!amount || isNaN(amount) || amount <= 0) {
        return json({ success: false, error: "Invalid or missing amount (must be > 0)" }, 400);
      }
      if (!categoryName) {
        return json({ success: false, error: "Missing required field: category" }, 400);
      }
    }

    // ── Resolve category_id from DB (strict — must exist) ──────────────────
    const matchedCategory = validCategories.find(
      (c) => c.name.toLowerCase() === categoryName!.toLowerCase()
    );
    if (!matchedCategory) {
      return json({
        success: false,
        error: `Unknown category: "${categoryName}"`,
        available_categories: validCategories.map((c) => c.name),
      }, 400);
    }

    // ── Resolve subcategory_id from DB (optional; strict if provided) ──────
    const categorySubs = allSubcategories.filter(
      (s) => s.category_id === matchedCategory.id
    );
    let matchedSubcategory: Subcategory | undefined;
    const isSkipSub =
      !subcategoryName ||
      subcategoryName.toLowerCase() === "skip" ||
      subcategoryName.toLowerCase().startsWith("⚡ skip");

    if (!isSkipSub) {
      matchedSubcategory = categorySubs.find(
        (s) => s.name.toLowerCase() === subcategoryName!.toLowerCase()
      );
      if (!matchedSubcategory) {
        return json({
          success: false,
          error: `Unknown subcategory "${subcategoryName}" for category "${matchedCategory.name}"`,
          available_subcategories: categorySubs.map((s) => s.name),
        }, 400);
      }
    } else if (body.voice_input && typeof body.voice_input === "string") {
      // Bonus for Voice Mode: auto-match subcategory if a voice word matches one
      const voiceWords = body.voice_input.toLowerCase().split(/\s+/);
      matchedSubcategory = categorySubs.find((s) => {
        const subWords = s.name.toLowerCase().split(/[\s/]+/).filter((w) => w.length > 2);
        return voiceWords.some((vw) => subWords.includes(vw));
      });
    }

    // ── Resolve account_id from DB ─────────────────────────────────────────
    const isDefaultAlias =
      !accountName ||
      accountName.toLowerCase() === "default" ||
      accountName.toLowerCase().startsWith("⚡ default");

    let resolvedAccount: Account | undefined;
    if (!isDefaultAlias) {
      resolvedAccount = allAccounts.find(
        (a) => a.name.toLowerCase() === accountName!.toLowerCase()
      );
      if (!resolvedAccount) {
        return json({
          success: false,
          error: `Unknown account: "${accountName}"`,
          available_accounts: allAccounts.map((a) => a.name),
        }, 400);
      }
    } else {
      // Default: salary account
      resolvedAccount = allAccounts.find((a) => a.is_salary_default) || allAccounts[0];
    }

    // ── Determine payment_method ───────────────────────────────────────────
    let paymentMethod = "Salary Account";
    if (resolvedAccount) {
      paymentMethod = guessPaymentMethod(resolvedAccount);
    }
    // Allow explicit override from body
    if (typeof body.payment_method === "string") {
      paymentMethod = body.payment_method;
    }

    // ── Build IST timestamp ────────────────────────────────────────────────
    const now = new Date();
    // Offset: IST = UTC+5:30
    const IST_OFFSET = 5.5 * 60 * 60 * 1000;
    const istNow = new Date(now.getTime() + IST_OFFSET);
    const dateISO = istNow.toISOString().replace("Z", "+05:30");

    // ── Insert transaction ─────────────────────────────────────────────────
    const payload = {
      date: dateISO,
      category_id: matchedCategory.id,
      subcategory_id: matchedSubcategory ? matchedSubcategory.id : null,
      amount: Math.round(amount * 100) / 100,
      payment_method: paymentMethod,
      account_id: resolvedAccount ? resolvedAccount.id : null,
      credit_card_id: null,
      cc_payment_type: null,
      notes: notes || null,
    };

    const { data: inserted, error: insertError } = await supabase
      .from("transactions")
      .insert(payload)
      .select("id")
      .single();

    if (insertError) {
      return json({ success: false, error: insertError.message }, 500);
    }

    const catLabel = matchedSubcategory
      ? `${matchedCategory.name} (${matchedSubcategory.name})`
      : matchedCategory.name;

    const summary = [
      `₹${amount}`,
      `→ ${catLabel}`,
      resolvedAccount ? `| ${resolvedAccount.name}` : "",
      notes ? `| ${notes}` : "",
    ]
      .filter(Boolean)
      .join(" ");

    return json({
      success: true,
      id: inserted.id,
      summary,
      details: {
        amount,
        category: matchedCategory.name,
        subcategory: matchedSubcategory?.name ?? null,
        account: resolvedAccount?.name ?? null,
        payment_method: paymentMethod,
        date: dateISO,
        notes,
      },
    });
  }

  return json({ success: false, error: "Method not allowed" }, 405);
});
