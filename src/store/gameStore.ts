import { create } from 'zustand';
import { v4 as uuidv4 } from 'uuid';
import {
  PlayerService, MatchService, TransactionService,
  NotificationService, ChallengeService, ChatService, AdminService,
  AdminWalletService,
  hashPassword, verifyPassword, initializeDatabase,
  type PlayerData, type TransactionData, type NotificationData,
  type ChallengeData,
} from '../lib/database';
import {
  initPlayerRealtime,
  initMatchRealtime,
  broadcastMove,
  broadcastMatchState,
  broadcastChatMessage,
  unsubscribeFromMatch,
  unsubscribeAll,
  type RealtimeMove,
  type RealtimeChatMessage,
  type MatchStateSync,
} from '../lib/realtime';
import {
  validateReceivedMove,
  createValidatedMove,
  reportCheat,
  incrementSuspicion,
  hashBoard,
  type MoveValidationContext,
} from '../lib/moveValidator';
import {
  startChallengeRealtime,
  stopChallengeRealtime,
  broadcastChallenge,
  broadcastChallengeUpdate,
} from '../lib/challengeRealtime';

// Codes d'erreur d'inscription
export type RegisterError = 'email_taken' | 'phone_taken' | 'unknown' | null;

// ─── Types ────────────────────────────────────────────────────────────────────
export type PieceColor = 'red' | 'black';
export type GameMode = 'ai' | 'online' | 'challenge';
export type AppView = 'home' | 'game' | 'dashboard' | 'wallet' | 'notifications' | 'admin' | 'auth' | 'challenge-setup';
export type AIDifficulty = 'simple' | 'easy' | 'normal' | 'hard' | 'extreme';
export type Currency = 'CDF' | 'USD';

// Wallet virtuel : donné à la création de compte, non retirable, pour tests/démos
export const VIRTUAL_WALLET_CDF = 54000;
export const VIRTUAL_WALLET_USD = 200;

export interface Piece {
  id: string;
  color: PieceColor;
  isKing: boolean;
  row: number;
  col: number;
}

export interface Move {
  fromRow: number;
  fromCol: number;
  toRow: number;
  toCol: number;
  capturedPieces?: { row: number; col: number }[];
}

export interface Player {
  id: string;
  name: string;
  firstName: string;
  phone: string;
  email: string;
  password: string;
  balance: number;
  virtualBalanceCDF: number;  // Wallet virtuel CDF — non retirable
  virtualBalanceUSD: number;  // Wallet virtuel USD — non retirable
  totalWins: number;
  totalLosses: number;
  totalDraws: number;
  totalEarnings: number;
  avatar: string;
  isOnline: boolean;
  preferredCurrency: Currency;
  role: 'player' | 'admin';
}

export interface GameState {
  pieces: Piece[];
  currentTurn: PieceColor;
  selectedPiece: Piece | null;
  validMoves: Move[];
  gameOver: boolean;
  winner: PieceColor | 'draw' | null;
  mode: GameMode;
  drawCount: number;
  matchId: string;
  betAmount: number;
  currency: Currency;
  timePerTurn: number;
  playerTimeLeft: number;
  opponentTimeLeft: number;
  boardSize: number;
  pieceCount: number;
  playerColor: PieceColor;
  opponentName: string;
  capturedRed: number;
  capturedBlack: number;
  is3D: boolean;
  playerPieceColor: string;
  opponentPieceColor: string;
  moveHistory: Move[];
  consecutiveDraws: number;
  aiDifficulty: AIDifficulty;
  // ─── Anti-double-déduction ───────────────────────────────────────────────
  // true = la mise a déjà été déduite du wallet (dans initGame)
  // Empêche tout re-déduction dans abandonGame ou makeMove (fin de partie)
  betDeducted: boolean;
  // true = la mise est en wallet VIRTUEL (non réel)
  useVirtualBet: boolean;
  // true = gains/pertes déjà traités (fin de partie déjà réglée financièrement)
  financialsSettled: boolean;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  content: string;
  timestamp: Date;
}

export interface Notification {
  id: string;
  type: 'challenge' | 'win' | 'loss' | 'deposit' | 'withdraw' | 'chat' | 'system';
  title: string;
  message: string;
  timestamp: Date;
  read: boolean;
  fromPlayer?: string;
  amount?: number;
  matchId?: string;
}

export interface Transaction {
  id: string;
  type: 'deposit' | 'withdraw' | 'win' | 'loss' | 'fee';
  amount: number;
  currency: Currency;
  timestamp: Date;
  description: string;
  status: 'pending' | 'completed' | 'failed';
}

export interface Challenge {
  id: string;
  fromPlayer: string;
  fromPlayerId: string;
  toPlayerId: string;
  betAmount: number;
  currency: Currency;
  pieceCount: number;
  boardSize: number;
  timePerTurn: number;
  status: 'pending' | 'accepted' | 'declined';
  timestamp: Date;
}

export interface OnlinePlayer {
  id: string;
  name: string;
  wins: number;
  isOnline: boolean;
  avatar: string;
  rank: number;
  earnings: number;
}

interface AppStore {
  currentUser: Player | null;
  isAuthenticated: boolean;
  authMode: 'login' | 'register' | 'forgot';
  currentView: AppView;
  previousView: AppView | null;
  logoClickCount: number;
  gameState: GameState | null;
  aiDifficulty: AIDifficulty;
  chatMessages: ChatMessage[];
  unreadMessages: number;
  chatOpen: boolean;
  notifications: Notification[];
  transactions: Transaction[];
  challenges: Challenge[];
  onlinePlayers: OnlinePlayer[];
  leaderboard: OnlinePlayer[];
  dbLoading: boolean;
  adminSettings: {
    aiMatchTime: number;
    challengeMatchTime: number;
    platformFee: number;
    maxBet: number;
    minBet: number;
    cdfRate: number;
    usdRate: number;
    defaultCurrency: Currency;
  };

  // Auth
  setAuthMode: (mode: 'login' | 'register' | 'forgot') => void;
  login: (email: string, password: string) => Promise<boolean>;
  register: (data: Partial<Player> & { password: string }) => Promise<RegisterError>;
  logout: () => void;
  forgotPassword: (email: string) => Promise<boolean>;
  // Wallet virtuel
  useVirtualBalance: (amount: number, currency: Currency) => Promise<boolean>;
  hasEnoughFunds: (amount: number, currency: Currency, useVirtual?: boolean) => boolean;

  // Navigation
  setCurrentView: (view: AppView) => void;
  handleLogoClick: () => void;

  // Game
  initGame: (mode: GameMode, options?: Partial<GameState> & { aiDiff?: AIDifficulty; useVirtual?: boolean }) => void;
  selectPiece: (piece: Piece) => void;
  makeMove: (move: Move) => void;
  aiMove: () => void;

  // Chat
  addChatMessage: (content: string) => void;
  pollChatMessages: () => Promise<void>;
  realtimeMatchActive: boolean;
  toggleChat: () => void;

  // Notifications
  addNotification: (notif: Omit<Notification, 'id' | 'timestamp' | 'read'>) => void;
  markNotificationsRead: () => void;
  loadNotifications: () => Promise<void>;

  // Wallet
  deposit: (amount: number, method: string, currency: Currency) => Promise<void>;
  withdraw: (amount: number, method: string, currency: Currency) => Promise<void>;
  updateBalance: (amount: number, type: Transaction['type'], description: string, currency?: Currency) => Promise<void>;
  loadTransactions: () => Promise<void>;

  // Challenges
  sendChallenge: (toPlayer: OnlinePlayer, betAmount: number, currency: Currency, pieceCount: number, boardSize: number, timePerTurn: number, useVirtual?: boolean, playerPieceColor?: string, opponentPieceColor?: string, is3D?: boolean) => Promise<void>;
  acceptChallenge: (challengeId: string) => Promise<void>;
  declineChallenge: (challengeId: string) => Promise<void>;
  loadChallenges: () => Promise<void>;

  // Players
  loadOnlinePlayers: () => Promise<void>;
  loadLeaderboard: () => Promise<void>;

  // Admin
  updateAdminSettings: (settings: Partial<AppStore['adminSettings']>) => Promise<void>;
  loadAdminSettings: () => Promise<void>;

  // Game
  abandonGame: () => void;

  // Utils
  decrementTimer: () => void;
  setAIDifficulty: (diff: AIDifficulty) => void;
  convertAmount: (amount: number, from: Currency, to: Currency) => number;
  initDB: () => Promise<void>;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function dbPlayerToStore(p: PlayerData): Player {
  return {
    id: p.id,
    name: p.lastName,
    firstName: p.firstName,
    phone: p.phone,
    email: p.email,
    password: '',
    balance: p.balance,
    virtualBalanceCDF: p.virtualBalanceCDF ?? VIRTUAL_WALLET_CDF,
    virtualBalanceUSD: p.virtualBalanceUSD ?? VIRTUAL_WALLET_USD,
    totalWins: p.totalWins,
    totalLosses: p.totalLosses,
    totalDraws: p.totalDraws,
    totalEarnings: p.totalEarnings,
    avatar: p.avatar,
    isOnline: p.isOnline,
    preferredCurrency: p.preferredCurrency,
    role: p.role,
  };
}

function dbTransactionToStore(t: TransactionData): Transaction {
  return {
    id: t.id,
    type: t.type,
    amount: t.amount,
    currency: t.currency,
    timestamp: new Date(t.createdAt),
    description: t.description,
    status: t.status,
  };
}

function dbNotificationToStore(n: NotificationData): Notification {
  return {
    id: n.id,
    type: n.type,
    title: n.title,
    message: n.message,
    timestamp: new Date(n.createdAt),
    read: n.read,
    fromPlayer: n.fromPlayer || undefined,
    amount: n.amount || undefined,
    matchId: n.matchId || undefined,
  };
}

function dbChallengeToStore(c: ChallengeData): Challenge {
  return {
    id: c.id,
    fromPlayer: c.fromPlayerName,
    fromPlayerId: c.fromPlayerId,
    toPlayerId: c.toPlayerId,
    betAmount: c.betAmount,
    currency: c.currency,
    pieceCount: c.pieceCount,
    boardSize: c.boardSize,
    timePerTurn: c.timePerTurn,
    status: c.status,
    timestamp: new Date(c.createdAt),
  };
}

// ══════════════════════════════════════════════════════════════════════════════
//  AFRICAN CHECKERS LOGIC
// ══════════════════════════════════════════════════════════════════════════════

function initPieces(boardSize: number = 10, pieceCount?: number): Piece[] {
  const pieces: Piece[] = [];
  const rows = boardSize;
  const piecesPerSide = pieceCount || (boardSize === 10 ? 20 : boardSize === 8 ? 12 : 9);
  let redCount = 0;
  let blackCount = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < rows; col++) {
      if ((row + col) % 2 === 1) {
        if (row < rows / 2 - 1 && redCount < piecesPerSide) {
          pieces.push({ id: uuidv4(), color: 'red', isKing: false, row, col });
          redCount++;
        } else if (row > rows / 2 && blackCount < piecesPerSide) {
          pieces.push({ id: uuidv4(), color: 'black', isKing: false, row, col });
          blackCount++;
        }
      }
    }
  }
  return pieces;
}

/** KING: flying king — can slide AND capture along any diagonal corridor */
function getKingMoves(piece: Piece, allPieces: Piece[], boardSize: number): Move[] {
  const moves: Move[] = [];
  const dirs = [[-1,-1],[-1,1],[1,-1],[1,1]];
  for (const [dr,dc] of dirs) {
    let r = piece.row + dr, c = piece.col + dc;
    while (r >= 0 && r < boardSize && c >= 0 && c < boardSize) {
      const occ = allPieces.find(p => p.row === r && p.col === c);
      if (!occ) { moves.push({ fromRow: piece.row, fromCol: piece.col, toRow: r, toCol: c }); r+=dr; c+=dc; }
      else break;
    }
  }
  return moves;
}

function getKingCaptures(piece: Piece, allPieces: Piece[], boardSize: number, alreadyCaptured: {row:number;col:number}[]): Move[] {
  const captures: Move[] = [];
  const opponent: PieceColor = piece.color === 'red' ? 'black' : 'red';
  const dirs = [[-1,-1],[-1,1],[1,-1],[1,1]];
  for (const [dr,dc] of dirs) {
    let r = piece.row + dr, c = piece.col + dc;
    let foundEnemy: Piece | null = null;
    while (r >= 0 && r < boardSize && c >= 0 && c < boardSize) {
      const occ = allPieces.find(p => p.row === r && p.col === c);
      if (!foundEnemy) {
        if (!occ) { r+=dr; c+=dc; continue; }
        const already = alreadyCaptured.find(cc => cc.row === r && cc.col === c);
        if (occ.color === opponent && !already) { foundEnemy = occ; r+=dr; c+=dc; continue; }
        else break;
      } else {
        if (!occ) {
          const newCap = [...alreadyCaptured, { row: foundEnemy.row, col: foundEnemy.col }];
          captures.push({ fromRow: piece.row, fromCol: piece.col, toRow: r, toCol: c, capturedPieces: newCap });
          const chains = getKingCaptures({ ...piece, row: r, col: c }, allPieces, boardSize, newCap);
          for (const ch of chains) {
            captures.push({ fromRow: piece.row, fromCol: piece.col, toRow: ch.toRow, toCol: ch.toCol, capturedPieces: ch.capturedPieces });
          }
          r+=dr; c+=dc;
        } else break;
      }
    }
  }
  return captures;
}

// ──────────────────────────────────────────────────────────────────────────────
// RÈGLE DU RETOUR EN ARRIÈRE (African Checkers)
// ✅ Retour arrière AUTORISÉ : uniquement si le pion MANGE un adversaire en reculant
// ❌ Retour arrière INTERDIT : simple déplacement sans capture → bloqué
// ──────────────────────────────────────────────────────────────────────────────

function getNormalCaptures(piece: Piece, allPieces: Piece[], boardSize: number, alreadyCaptured: {row:number;col:number}[]): Move[] {
  const captures: Move[] = [];
  const opponent: PieceColor = piece.color === 'red' ? 'black' : 'red';
  // ✅ Les 4 directions sont vérifiées pour la CAPTURE (y compris retour arrière)
  // Un pion PEUT manger en arrière — règle africaine stricte
  const dirs = [[-1,-1],[-1,1],[1,-1],[1,1]];
  for (const [dr,dc] of dirs) {
    const midRow = piece.row + dr, midCol = piece.col + dc;
    const landRow = piece.row + dr*2, landCol = piece.col + dc*2;
    if (landRow >= 0 && landRow < boardSize && landCol >= 0 && landCol < boardSize) {
      const midPiece = allPieces.find(p => p.row === midRow && p.col === midCol && p.color === opponent);
      const landOcc = allPieces.find(p => p.row === landRow && p.col === landCol);
      const already = alreadyCaptured.find(cc => cc.row === midRow && cc.col === midCol);
      if (midPiece && !landOcc && !already) {
        const newCap = [...alreadyCaptured, { row: midRow, col: midCol }];
        captures.push({ fromRow: piece.row, fromCol: piece.col, toRow: landRow, toCol: landCol, capturedPieces: newCap });
        // Chaîne de captures : continue depuis la nouvelle position dans les 4 dirs
        const chains = getNormalCaptures({ ...piece, row: landRow, col: landCol }, allPieces, boardSize, newCap);
        for (const ch of chains) {
          captures.push({ fromRow: piece.row, fromCol: piece.col, toRow: ch.toRow, toCol: ch.toCol, capturedPieces: ch.capturedPieces });
        }
      }
    }
  }
  return captures;
}

function getSimpleMoves(piece: Piece, allPieces: Piece[], boardSize: number): Move[] {
  // ❌ RETOUR ARRIÈRE INTERDIT pour un déplacement simple sans capture
  // Seuls les mouvements en avant sont autorisés pour un pion non-roi sans prise
  const forwardDirs: number[][] = piece.color === 'red' ? [[1,-1],[1,1]] : [[-1,-1],[-1,1]];
  const simpleMoves: Move[] = [];
  for (const [dr,dc] of forwardDirs) {
    const nr = piece.row + dr, nc = piece.col + dc;
    if (nr >= 0 && nr < boardSize && nc >= 0 && nc < boardSize) {
      if (!allPieces.find(p => p.row === nr && p.col === nc)) {
        simpleMoves.push({ fromRow: piece.row, fromCol: piece.col, toRow: nr, toCol: nc });
      }
    }
  }
  return simpleMoves;
}

function getValidMoves(piece: Piece, allPieces: Piece[], boardSize: number = 10): Move[] {
  if (piece.isKing) {
    // Roi : captures en priorité, sinon tous les déplacements libres en diagonale
    const caps = getKingCaptures(piece, allPieces, boardSize, []);
    return caps.length > 0 ? caps : getKingMoves(piece, allPieces, boardSize);
  }
  // Pion normal :
  // 1. Cherche d'abord les captures (toutes directions, y compris arrière) ← OBLIGATOIRE
  const caps = getNormalCaptures(piece, allPieces, boardSize, []);
  if (caps.length > 0) return caps; // Capture obligatoire prioritaire
  // 2. Sinon : uniquement les mouvements simples EN AVANT (retour arrière BLOQUÉ)
  return getSimpleMoves(piece, allPieces, boardSize);
}

function hasMandatoryCapture(pieces: Piece[], color: PieceColor, boardSize: number): boolean {
  return pieces.filter(p => p.color === color).some(p => {
    const moves = getValidMoves(p, pieces, boardSize);
    return moves.some(m => m.capturedPieces && m.capturedPieces.length > 0);
  });
}

function checkGameOver(pieces: Piece[], currentTurn: PieceColor, boardSize: number, consecutiveDraws: number)
  : { over: boolean; winner: PieceColor | 'draw' | null } {
  const red = pieces.filter(p => p.color === 'red');
  const black = pieces.filter(p => p.color === 'black');
  if (red.length === 0) return { over: true, winner: 'black' };
  if (black.length === 0) return { over: true, winner: 'red' };
  const hasMove = pieces.filter(p => p.color === currentTurn).some(p => getValidMoves(p, pieces, boardSize).length > 0);
  if (!hasMove) return { over: true, winner: currentTurn === 'red' ? 'black' : 'red' };
  // 4th draw rule
  if (consecutiveDraws >= 3) {
    if (red.length > black.length) return { over: true, winner: 'red' };
    if (black.length > red.length) return { over: true, winner: 'black' };
    return { over: true, winner: 'draw' };
  }
  return { over: false, winner: null };
}

// ── AI ENGINE ─────────────────────────────────────────────────────────────────

function evaluateBoard(pieces: Piece[], aiColor: PieceColor, boardSize: number): number {
  const opponent: PieceColor = aiColor === 'red' ? 'black' : 'red';
  let score = 0;
  for (const p of pieces) {
    const isAI = p.color === aiColor;
    const sign = isAI ? 1 : -1;
    let val = p.isKing ? 30 : 10;
    if (!p.isKing) {
      const adv = isAI ? (aiColor === 'red' ? p.row : boardSize-1-p.row) : (opponent === 'red' ? p.row : boardSize-1-p.row);
      val += adv * 0.5;
    }
    val += (boardSize/2 - Math.abs(p.col - boardSize/2)) * 0.3;
    score += sign * val;
  }
  return score;
}

function minimax(pieces: Piece[], depth: number, alpha: number, beta: number, isMax: boolean, aiColor: PieceColor, boardSize: number, consecDraws: number): number {
  const opp: PieceColor = aiColor === 'red' ? 'black' : 'red';
  const cur: PieceColor = isMax ? aiColor : opp;
  const { over, winner } = checkGameOver(pieces, cur, boardSize, consecDraws);
  if (over) return winner === aiColor ? 10000+depth : winner === opp ? -10000-depth : 0;
  if (depth === 0) return evaluateBoard(pieces, aiColor, boardSize);
  const allMoves: { piece: Piece; move: Move }[] = [];
  for (const p of pieces.filter(pp => pp.color === cur)) {
    for (const m of getValidMoves(p, pieces, boardSize)) allMoves.push({ piece: p, move: m });
  }
  const capMoves = allMoves.filter(x => x.move.capturedPieces?.length);
  const cands = capMoves.length > 0 ? capMoves : allMoves;
  let best = isMax ? -Infinity : Infinity;
  for (const { move } of cands) {
    let np = pieces.map(p => ({ ...p }));
    if (move.capturedPieces) np = np.filter(p => !move.capturedPieces!.find(c => c.row === p.row && c.col === p.col));
    const mp = np.find(p => p.row === move.fromRow && p.col === move.fromCol);
    if (!mp) continue;
    mp.row = move.toRow; mp.col = move.toCol;
    if (mp.color === 'red' && mp.row === boardSize-1) mp.isKing = true;
    if (mp.color === 'black' && mp.row === 0) mp.isKing = true;
    const val = minimax(np, depth-1, alpha, beta, !isMax, aiColor, boardSize, consecDraws);
    if (isMax) { best = Math.max(best, val); alpha = Math.max(alpha, val); }
    else { best = Math.min(best, val); beta = Math.min(beta, val); }
    if (beta <= alpha) break;
  }
  return best;
}

function getAIMove(pieces: Piece[], aiColor: PieceColor, boardSize: number, difficulty: AIDifficulty, consecDraws: number): Move | null {
  const allMoves: { piece: Piece; move: Move }[] = [];
  for (const p of pieces.filter(pp => pp.color === aiColor)) {
    for (const m of getValidMoves(p, pieces, boardSize)) allMoves.push({ piece: p, move: m });
  }
  if (allMoves.length === 0) return null;
  const capMoves = allMoves.filter(x => x.move.capturedPieces?.length);
  const cands = capMoves.length > 0 ? capMoves : allMoves;
  if (difficulty === 'simple') return cands[Math.floor(Math.random() * cands.length)].move;
  if (difficulty === 'easy') {
    return capMoves.length > 0
      ? capMoves[Math.floor(Math.random() * capMoves.length)].move
      : cands[Math.floor(Math.random() * cands.length)].move;
  }
  const depthMap: Record<AIDifficulty, number> = { simple:1, easy:2, normal:3, hard:5, extreme:7 };
  const noiseMap: Record<AIDifficulty, number> = { simple:0, easy:0, normal:1.5, hard:0.5, extreme:0 };
  const depth = depthMap[difficulty];
  const noise = noiseMap[difficulty];
  let bestScore = -Infinity, bestMove: Move | null = null;
  for (const { move } of cands) {
    let np = pieces.map(p => ({ ...p }));
    if (move.capturedPieces) np = np.filter(p => !move.capturedPieces!.find(c => c.row === p.row && c.col === p.col));
    const mp = np.find(p => p.row === move.fromRow && p.col === move.fromCol);
    if (!mp) continue;
    mp.row = move.toRow; mp.col = move.toCol;
    if (mp.color === 'red' && mp.row === boardSize-1) mp.isKing = true;
    if (mp.color === 'black' && mp.row === 0) mp.isKing = true;
    const score = minimax(np, depth-1, -Infinity, Infinity, false, aiColor, boardSize, consecDraws)
      + (Math.random() - 0.5) * noise;
    if (score > bestScore) { bestScore = score; bestMove = move; }
  }
  return bestMove || cands[0].move;
}

// ══════════════════════════════════════════════════════════════════════════════
//  ZUSTAND STORE
// ══════════════════════════════════════════════════════════════════════════════

export const useGameStore = create<AppStore>((set, get) => ({
  currentUser: null,
  isAuthenticated: false,
  authMode: 'login',
  currentView: 'home',
  previousView: null,
  logoClickCount: 0,
  gameState: null,
  aiDifficulty: 'normal',
  chatMessages: [],
  unreadMessages: 0,
  chatOpen: false,
  notifications: [],
  transactions: [],
  challenges: [],
  onlinePlayers: [],
  leaderboard: [],
  dbLoading: false,
  realtimeMatchActive: false,
  adminSettings: {
    aiMatchTime: 30,
    challengeMatchTime: 60,
    platformFee: 2,
    maxBet: 500000,
    minBet: 500,
    cdfRate: 2800,
    usdRate: 1,
    defaultCurrency: 'CDF',
  },

  // ── DB Init ────────────────────────────────────────────────────────────────
  initDB: async () => {
    // 1. Init données par défaut + suppression matchs IA résiduels
    initializeDatabase();
    // 2. Nettoyage supplémentaire Supabase des matchs IA (si configuré)
    await MatchService.cleanAIMatches();
    // 3. Chargement config admin
    await get().loadAdminSettings();
    // 4. Chargement classement et joueurs en ligne
    await get().loadLeaderboard();
    await get().loadOnlinePlayers();
  },

  // ── Auth ───────────────────────────────────────────────────────────────────
  setAuthMode: (mode) => set({ authMode: mode }),

  login: async (email, password) => {
    set({ dbLoading: true });
    const player = await PlayerService.findByEmail(email);
    set({ dbLoading: false });
    if (!player) return false;
    if (!verifyPassword(password, player.passwordHash)) return false;
    await PlayerService.setOnline(player.id, true);
    const user = dbPlayerToStore(player);
    set({ currentUser: user, isAuthenticated: true, currentView: 'home' });
    await get().loadNotifications();
    await get().loadTransactions();
    await get().loadChallenges();

    // ── Initialiser Supabase Realtime pour ce joueur ──
    initPlayerRealtime(
      {
        playerId: player.id,
        playerName: `${player.firstName} ${player.lastName}`,
        isOnline: true,
        currentMatch: null,
      },
      {
        onNotification: (notif) => {
          const n: Notification = {
            id: notif.id,
            type: notif.type as Notification['type'],
            title: notif.title,
            message: notif.message,
            timestamp: new Date(notif.createdAt),
            read: false,
            fromPlayer: notif.fromPlayer || undefined,
            amount: notif.amount || undefined,
            matchId: notif.matchId || undefined,
          };
          set(s => ({ notifications: [n, ...s.notifications] }));
        },
        onChallengeUpdate: (update) => {
          set(s => ({
            challenges: s.challenges.map(c =>
              c.id === update.challengeId ? { ...c, status: update.status } : c
            ),
          }));
        },
        onNewChallenge: async (challengeRaw) => {
          // Recharger les défis quand un nouveau arrive (via Realtime notifications)
          await get().loadChallenges();
          // Afficher une notification immédiate
          if (challengeRaw) {
            const c = challengeRaw as Record<string, unknown>;
            get().addNotification({
              type: 'challenge',
              title: `⚔️ Nouveau défi de ${c.from_player_name || c.fromPlayerName || 'un joueur'}!`,
              message: `Mise: ${Number(c.bet_amount || c.betAmount || 0).toLocaleString()} ${c.currency || 'CDF'} • ${c.board_size || c.boardSize || 10}×${c.board_size || c.boardSize || 10}`,
              fromPlayer: String(c.from_player_name || c.fromPlayerName || ''),
              matchId: String(c.id || ''),
            });
          }
        },
        onPresenceSync: (players) => {
          // Mettre à jour les joueurs en ligne depuis la présence Realtime
          const mapped: OnlinePlayer[] = players.map((p, i) => ({
            id: p.playerId,
            name: p.playerName,
            wins: 0,
            isOnline: p.isOnline,
            avatar: '😊',
            rank: i + 1,
            earnings: 0,
          }));
          if (mapped.length > 0) set({ onlinePlayers: mapped });
        },
      }
    );

    // ── Démarrer le système Realtime des défis (Supabase + polling 4s) ──
    startChallengeRealtime(player.id, {
      // Nouveau défi reçu en temps réel → recharger + notifier
      onNewChallenge: async (challenge) => {
        console.info('[Store] ⚔️ Défi entrant temps réel:', challenge.fromPlayerName);
        // Ajouter dans localStorage s'il n'existe pas encore
        const existing = await ChallengeService.getByPlayer(player.id);
        if (!existing.find(c => c.id === challenge.id)) {
          const { ChallengeService: CS } = await import('../lib/database');
          // Sauvegarder dans localStorage pour que l'autre onglet le voit
          const chals = JSON.parse(localStorage.getItem('dames_challenges') || '[]') as ChallengeData[];
          if (!chals.find((c: ChallengeData) => c.id === challenge.id)) {
            chals.unshift(challenge);
            localStorage.setItem('dames_challenges', JSON.stringify(chals));
          }
          void CS;
        }
        await get().loadChallenges();
        // Notification sonore/visuelle
        get().addNotification({
          type: 'challenge',
          title: `⚔️ Défi de ${challenge.fromPlayerName}!`,
          message: `Mise: ${challenge.betAmount.toLocaleString()} ${challenge.currency} • Plateau ${challenge.boardSize}×${challenge.boardSize} • ${challenge.pieceCount} pions`,
          fromPlayer: challenge.fromPlayerName,
          matchId: challenge.id,
        });
      },
      // Statut mis à jour (accepté/refusé)
      onChallengeUpdate: async (id, status) => {
        set(s => ({
          challenges: s.challenges.map(c =>
            c.id === id ? { ...c, status } : c
          ),
        }));
        if (status === 'accepted') {
          get().addNotification({
            type: 'challenge',
            title: '✅ Défi accepté!',
            message: 'Votre défi a été accepté — la partie commence!',
          });
        }
      },
      // Rechargement complet (polling détecte un changement)
      onReload: async () => {
        await get().loadChallenges();
        await get().loadNotifications();
      },
    });

    return true;
  },

  register: async (data) => {
    set({ dbLoading: true });
    // Vérification email unique
    const emailExists = await PlayerService.findByEmail(data.email || '');
    if (emailExists) { set({ dbLoading: false }); return 'email_taken'; }
    // Vérification téléphone unique
    const phoneExists = await PlayerService.findByPhone(data.phone || '');
    if (phoneExists) { set({ dbLoading: false }); return 'phone_taken'; }

    const player = await PlayerService.create({
      firstName: data.firstName || '',
      lastName: data.name || '',
      phone: data.phone || '',
      email: data.email || '',
      passwordHash: hashPassword(data.password || ''),
      balance: 0,
      virtualBalanceCDF: VIRTUAL_WALLET_CDF,
      virtualBalanceUSD: VIRTUAL_WALLET_USD,
      totalWins: 0,
      totalLosses: 0,
      totalDraws: 0,
      totalEarnings: 0,
      avatar: ['😊','🦁','🐯','🦅','🦊','🐆','👑','⭐'][Math.floor(Math.random() * 8)],
      isOnline: true,
      preferredCurrency: 'CDF',
      role: 'player',
    });
    set({ dbLoading: false });
    if (!player) return 'unknown';
    set({ currentUser: dbPlayerToStore(player), isAuthenticated: true, currentView: 'home' });
    await get().addNotification({
      type: 'deposit',
      title: '🎁 Bienvenue! Wallet virtuel offert',
      message: `Vous recevez 54 000 FC (200$) virtuels pour tester — non retirables. Faites un dépôt pour jouer des défis réels.`,
      amount: VIRTUAL_WALLET_CDF,
    });
    return null; // null = succès
  },

  // ── Wallet Virtuel ────────────────────────────────────────────────────────
  useVirtualBalance: async (amount: number, currency: Currency) => {
    const { currentUser } = get();
    if (!currentUser) return false;
    const amtCDF = currency === 'USD' ? amount * get().adminSettings.cdfRate : amount;
    const amtUSD = currency === 'CDF' ? amount / get().adminSettings.cdfRate : amount;

    if (currency === 'CDF' && currentUser.virtualBalanceCDF < amtCDF) return false;
    if (currency === 'USD' && currentUser.virtualBalanceUSD < amtUSD) return false;

    const updatedUser: Player = {
      ...currentUser,
      virtualBalanceCDF: currentUser.virtualBalanceCDF - (currency === 'CDF' ? amtCDF : amtCDF),
      virtualBalanceUSD: currentUser.virtualBalanceUSD - (currency === 'USD' ? amtUSD : amtUSD),
    };
    set({ currentUser: updatedUser });
    await PlayerService.update(currentUser.id, {
      virtualBalanceCDF: updatedUser.virtualBalanceCDF,
      virtualBalanceUSD: updatedUser.virtualBalanceUSD,
    });
    return true;
  },

  hasEnoughFunds: (amount: number, currency: Currency, useVirtual = false) => {
    const { currentUser, adminSettings } = get();
    if (!currentUser) return false;
    const amtCDF = currency === 'USD' ? amount * adminSettings.cdfRate : amount;
    if (useVirtual) {
      return currentUser.virtualBalanceCDF >= amtCDF || currentUser.balance >= amtCDF;
    }
    return currentUser.balance >= amtCDF;
  },

  logout: async () => {
    const { currentUser, gameState } = get();
    if (currentUser) await PlayerService.setOnline(currentUser.id, false);
    // Désabonner de tous les canaux Realtime
    if (gameState) unsubscribeFromMatch(gameState.matchId);
    unsubscribeAll();
    // Arrêter le polling et les subscriptions des défis
    stopChallengeRealtime();
    set({ currentUser: null, isAuthenticated: false, currentView: 'home', logoClickCount: 0, gameState: null, realtimeMatchActive: false, challenges: [], notifications: [] });
  },

  forgotPassword: async (email) => {
    return await PlayerService.sendPasswordReset(email);
  },

  // ── Navigation ────────────────────────────────────────────────────────────
  setCurrentView: (view) => set(s => ({ currentView: view, previousView: s.currentView })),

  handleLogoClick: () => {
    const { logoClickCount } = get();
    const n = logoClickCount + 1;
    if (n >= 5) {
      set({ logoClickCount: 0, currentView: 'admin' });
    } else {
      set({ logoClickCount: n });
      setTimeout(() => set(s => ({ logoClickCount: Math.max(0, s.logoClickCount - 1) })), 3000);
    }
  },

  // ── Game ──────────────────────────────────────────────────────────────────
  initGame: (mode, options = {}) => {
    const { adminSettings, aiDifficulty: storeDiff, currentUser } = get();
    const boardSize = options.boardSize || 10;
    const pieces = initPieces(boardSize, options.pieceCount);
    const timePerTurn = options.timePerTurn || (mode === 'ai' ? adminSettings.aiMatchTime : adminSettings.challengeMatchTime);
    const diff: AIDifficulty = options.aiDiff || storeDiff;
    const matchId = uuidv4();
    const useVirtual = options.useVirtual || false;

    // ── Déduction de la mise — UNE SEULE FOIS dans initGame ────────────────
    // betDeducted sera mis à true IMMÉDIATEMENT après déduction
    // abandonGame et makeMove vérifieront ce flag avant toute opération financière
    let betDeducted = false;
    if (mode !== 'ai' && options.betAmount && options.betAmount > 0 && currentUser) {
      const amt = options.betAmount;
      const curr = options.currency || adminSettings.defaultCurrency;
      if (useVirtual) {
        // Déduire du wallet virtuel
        const amtCDF = curr === 'USD' ? amt * adminSettings.cdfRate : amt;
        const newVirt = Math.max(0, currentUser.virtualBalanceCDF - amtCDF);
        const updatedUser = { ...currentUser, virtualBalanceCDF: newVirt };
        set({ currentUser: updatedUser });
        PlayerService.update(currentUser.id, { virtualBalanceCDF: newVirt });
      } else {
        // Déduire du solde réel
        const newBal = Math.max(0, currentUser.balance - amt);
        const updatedUser = { ...currentUser, balance: newBal };
        set({ currentUser: updatedUser });
        PlayerService.update(currentUser.id, { balance: newBal });
      }
      betDeducted = true; // ✅ Marquer la mise comme déduite
    }

    // ── Attribution des couleurs selon le mode et le rôle ──
    // En ligne/défi : l'émetteur joue 'black' (rouge sur le plateau = adversaire)
    //                 l'acceptant joue 'red'   (convention africaine : red commence)
    // En IA : le joueur humain joue toujours 'black', l'IA joue 'red' (red commence)
    const playerColor: PieceColor = options.playerColor || 'black';

    // ⚠️ Ne JAMAIS sauvegarder les matchs IA en base de données
    set({
      gameState: {
        pieces,
        currentTurn: 'red',  // 'red' commence toujours (convention africaine)
        selectedPiece: null,
        validMoves: [],
        gameOver: false,
        winner: null,
        mode,
        drawCount: 0,
        matchId,
        betAmount: options.betAmount || 0,
        currency: options.currency || adminSettings.defaultCurrency,
        timePerTurn,
        playerTimeLeft: timePerTurn,
        opponentTimeLeft: timePerTurn,
        boardSize,
        pieceCount: pieces.filter(p => p.color === 'red').length,
        playerColor,
        opponentName: options.opponentName || (mode === 'ai' ? 'Intelligence Artificielle' : 'Adversaire'),
        capturedRed: 0,
        capturedBlack: 0,
        is3D: options.is3D || false,
        playerPieceColor: options.playerPieceColor || '#dc2626',
        opponentPieceColor: options.opponentPieceColor || '#1f2937',
        moveHistory: [],
        consecutiveDraws: 0,
        aiDifficulty: diff,
        // ─── Flags anti-double-déduction ───────────────────────────────────
        betDeducted,            // true = mise déjà retirée du wallet
        useVirtualBet: useVirtual, // true = mise sur wallet virtuel
        financialsSettled: false,  // false = gains/pertes pas encore réglés
      },
      currentView: 'game',
    });

    if (mode === 'ai') {
      setTimeout(() => {
        const st = get().gameState;
        if (!st || st.gameOver) return;
        const aiMv = getAIMove(st.pieces, 'red', st.boardSize, diff, st.consecutiveDraws);
        if (aiMv) get().makeMove(aiMv);
      }, 800);
    }

    // ── Initialiser Realtime pour les matchs en ligne/défi ──
    if (mode !== 'ai' && currentUser) {
      const capturedCurrentUser = currentUser;
      const rt = initMatchRealtime(matchId, capturedCurrentUser.id, {
        // ══════════════════════════════════════════════════════════════════════
        // RÉCEPTION D'UN COUP ADVERSE — VALIDATION ANTI-TRICHE OBLIGATOIRE
        // Le coup reçu est validé INDÉPENDAMMENT avant d'être appliqué
        // ══════════════════════════════════════════════════════════════════════
        onMove: (rtMove: RealtimeMove) => {
          const st = get().gameState;
          if (!st || st.gameOver) return;
          // Ignorer si c'est notre propre coup rebondissant
          if (rtMove.playerId === capturedCurrentUser.id) return;
          // Ignorer si ce n'est pas le tour de l'adversaire
          if (st.currentTurn === st.playerColor) return;

          // ── Déterminer la couleur de l'expéditeur ──
          const senderColor = st.playerColor === 'red' ? 'black' : 'red';

          // ── Contexte de validation ──
          const ctx: MoveValidationContext = {
            currentPieces: st.pieces,
            boardSize: st.boardSize,
            currentTurn: st.currentTurn,
            senderColor,
            matchId: st.matchId,
            boardHash: rtMove.boardHash,
          };

          // ── Valider le coup reçu ──
          const validatedMove = {
            move: {
              fromRow: rtMove.fromRow,
              fromCol: rtMove.fromCol,
              toRow: rtMove.toRow,
              toCol: rtMove.toCol,
              capturedPieces: rtMove.capturedPieces,
            },
            playerId: rtMove.playerId,
            matchId: rtMove.matchId,
            timestamp: rtMove.timestamp,
            nonce: rtMove.nonce ?? `fallback-${Date.now()}-${Math.random()}`,
            boardHash: rtMove.boardHash ?? hashBoard(st.pieces),
            signature: rtMove.signature ?? '',
          };

          const result = validateReceivedMove(validatedMove, ctx);

          if (!result.valid) {
            // ══════════════════════════════════════════════════════════════
            // COUP INVALIDE — TENTATIVE DE TRICHE DÉTECTÉE
            // ══════════════════════════════════════════════════════════════
            console.error(`[AntiCheat] 🚨 Coup invalide reçu:`, result.reason);

            reportCheat(
              st.matchId,
              rtMove.playerId,
              st.opponentName,
              validatedMove.move,
              result.reason ?? 'Coup invalide',
              st.pieces,
            );

            const suspicion = incrementSuspicion(rtMove.playerId);

            if (suspicion === 'banned') {
              // Joueur banni — déclaré perdant
              get().addNotification({
                type: 'system',
                title: '🚫 Triche détectée!',
                message: `L'adversaire a tenté de tricher. Vous êtes déclaré vainqueur!`,
              });
              set({
                gameState: {
                  ...st,
                  gameOver: true,
                  winner: st.playerColor,
                },
              });
              unsubscribeFromMatch(st.matchId);
            } else if (suspicion === 'warning') {
              get().addNotification({
                type: 'system',
                title: '⚠️ Comportement suspect',
                message: `Des coups invalides ont été détectés. L'adversaire est sous surveillance.`,
              });
            }
            return; // Refuser d'appliquer le coup invalide
          }

          // ✅ COUP VALIDE — appliquer directement sans re-validation
          // Utiliser makeMove en mode "adversaire" (bypass de la vérification de couleur)
          get().makeMove({
            fromRow: rtMove.fromRow,
            fromCol: rtMove.fromCol,
            toRow: rtMove.toRow,
            toCol: rtMove.toCol,
            capturedPieces: rtMove.capturedPieces,
          });
        },
        // État complet du match reçu (réconciliation)
        onMatchState: (state: MatchStateSync) => {
          const st = get().gameState;
          if (!st || st.matchId !== state.matchId) return;
          if (state.gameOver && !st.gameOver) {
            set({ gameState: { ...st, gameOver: true, winner: state.winner } });
          }
        },
        // Message de chat reçu en temps réel
        onChatMessage: (msg: RealtimeChatMessage) => {
          const newMsg: ChatMessage = {
            id: msg.id,
            senderId: msg.senderId,
            senderName: msg.senderName,
            content: msg.content,
            timestamp: new Date(msg.createdAt),
          };
          set(s => ({
            chatMessages: [...s.chatMessages, newMsg],
            unreadMessages: s.chatOpen ? 0 : s.unreadMessages + 1,
          }));
        },
        // Adversaire a quitté
        onOpponentLeft: () => {
          const st = get().gameState;
          if (!st || st.gameOver) return;
          get().addNotification({
            type: 'system',
            title: '⚠️ Adversaire déconnecté',
            message: 'Votre adversaire a quitté la partie. Vous êtes déclaré vainqueur!',
          });
          set({ gameState: { ...st, gameOver: true, winner: st.playerColor } });
          unsubscribeFromMatch(matchId);
        },
      });
      rt.then((active) => set({ realtimeMatchActive: active }));
    }
  },

  selectPiece: (piece) => {
    const { gameState, currentUser } = get();
    if (!gameState || gameState.gameOver) return;
    if (piece.color !== gameState.currentTurn) return;

    // ── Restriction en ligne / défi : chaque joueur ne contrôle QUE ses pions ──
    // En mode 'ai' : seul le joueur humain joue (playerColor)
    // En mode 'online'/'challenge' : chaque joueur contrôle uniquement sa couleur (playerColor)
    if (gameState.mode === 'ai') {
      // Bloquer si ce n'est pas le tour du joueur humain
      if (gameState.currentTurn !== gameState.playerColor) return;
    } else {
      // En ligne/défi : vérifier que le joueur courant contrôle bien ce pion
      // Le joueur qui a créé la session contrôle playerColor
      // On identifie le joueur par currentUser
      if (!currentUser) return;
      // Seuls les pions de la couleur assignée au joueur courant sont jouables
      if (piece.color !== gameState.playerColor) return;
      // Bloquer si ce n'est pas le tour du joueur
      if (gameState.currentTurn !== gameState.playerColor) return;
    }

    const mandatory = hasMandatoryCapture(gameState.pieces, piece.color, gameState.boardSize);
    let validMoves = getValidMoves(piece, gameState.pieces, gameState.boardSize);
    if (mandatory) validMoves = validMoves.filter(m => m.capturedPieces && m.capturedPieces.length > 0);
    set({ gameState: { ...gameState, selectedPiece: piece, validMoves } });
  },

  makeMove: (move) => {
    const { gameState, adminSettings, currentUser } = get();
    if (!gameState || gameState.gameOver) return;

    // ══════════════════════════════════════════════════════════════════════════
    // VALIDATION OBLIGATOIRE dans makeMove — IMPOSSIBLE À CONTOURNER
    // Même si selectPiece est bypassé (console DevTools, appel direct, triche),
    // makeMove RECALCULE et VÉRIFIE la légalité du coup de façon indépendante.
    // ══════════════════════════════════════════════════════════════════════════

    // ── 1. Vérifier que la pièce existe sur le plateau ──────────────────────
    const movingPiece = gameState.pieces.find(
      p => p.row === move.fromRow && p.col === move.fromCol
    );
    if (!movingPiece) {
      console.error(`[MoveValidator] ❌ Aucun pion en (${move.fromRow},${move.fromCol}) — coup rejeté`);
      return;
    }

    // ── 2. Vérifier que c'est bien le tour de la couleur qui joue ───────────
    if (movingPiece.color !== gameState.currentTurn) {
      console.error(`[MoveValidator] ❌ Ce n'est pas le tour de ${movingPiece.color} — coup rejeté`);
      return;
    }

    // ── 3. En mode en ligne/défi : vérifier que le joueur ne joue PAS les pions adverses ──
    // (l'IA et le mode adversaire en ligne passent cette vérification via leur couleur)
    if (gameState.mode !== 'ai' && currentUser) {
      // Le joueur local ne peut jouer QUE sa couleur assignée
      if (movingPiece.color !== gameState.playerColor) {
        console.error(`[MoveValidator] ❌ Tentative de jouer les pions adverses (${movingPiece.color}) — coup rejeté`);
        return;
      }
    }

    // ── 4. Vérifier la destination dans les bornes ──────────────────────────
    if (
      move.toRow < 0 || move.toRow >= gameState.boardSize ||
      move.toCol < 0 || move.toCol >= gameState.boardSize
    ) {
      console.error(`[MoveValidator] ❌ Destination (${move.toRow},${move.toCol}) hors plateau — coup rejeté`);
      return;
    }

    // ── 5. Vérifier que la destination est libre ────────────────────────────
    const destOccupied = gameState.pieces.find(
      p => p.row === move.toRow && p.col === move.toCol
    );
    if (destOccupied) {
      console.error(`[MoveValidator] ❌ Destination (${move.toRow},${move.toCol}) occupée — coup rejeté`);
      return;
    }

    // ── 6. Recalculer indépendamment les coups valides pour ce pion ─────────
    const computedValidMoves = getValidMoves(movingPiece, gameState.pieces, gameState.boardSize);

    // ── 7. Vérifier la règle de capture obligatoire (globale) ───────────────
    // Si UNE capture est disponible pour n'importe quel pion de la couleur courante,
    // le joueur DOIT capturer — il ne peut pas faire un simple déplacement.
    const mandatoryCapture = hasMandatoryCapture(
      gameState.pieces,
      movingPiece.color,
      gameState.boardSize
    );

    const allowedMoves = mandatoryCapture
      ? computedValidMoves.filter(m => m.capturedPieces && m.capturedPieces.length > 0)
      : computedValidMoves;

    // ── 8. Vérifier que le coup demandé est dans la liste des coups autorisés ─
    const isLegal = allowedMoves.some(
      vm => vm.toRow === move.toRow && vm.toCol === move.toCol
    );

    if (!isLegal) {
      // Diagnostiquer pourquoi le coup est illégal
      const allMovesForPiece = getValidMoves(movingPiece, gameState.pieces, gameState.boardSize);
      const isInAllMoves = allMovesForPiece.some(vm => vm.toRow === move.toRow && vm.toCol === move.toCol);

      if (mandatoryCapture && isInAllMoves) {
        console.error(`[MoveValidator] ❌ CAPTURE OBLIGATOIRE ignorée — le joueur doit manger`);
      } else {
        // Vérifier si c'est un retour arrière sans capture
        const isBackward = movingPiece.color === 'red'
          ? move.toRow < move.fromRow
          : move.toRow > move.fromRow;
        if (isBackward && !movingPiece.isKing) {
          console.error(`[MoveValidator] ❌ RETOUR ARRIÈRE sans capture — interdit pour les pions normaux`);
        } else {
          console.error(`[MoveValidator] ❌ Coup illégal (${move.fromRow},${move.fromCol})→(${move.toRow},${move.toCol}) — non dans les coups valides`);
        }
      }
      return; // ← REJET DU COUP — rien n'est modifié
    }

    // ── 9. Vérifier les pièces capturées déclarées (si capture) ────────────
    // Utiliser les captures calculées localement (source de vérité),
    // pas celles envoyées par le client potentiellement tricheur.
    const localMatchingMove = allowedMoves.find(
      vm => vm.toRow === move.toRow && vm.toCol === move.toCol
    );
    // Remplacer les capturedPieces déclarées par celles calculées localement
    const verifiedMove: Move = {
      ...move,
      capturedPieces: localMatchingMove?.capturedPieces ?? move.capturedPieces,
    };

    // ✅ COUP VALIDÉ — Application sur le plateau
    let newPieces = gameState.pieces.map(p => ({ ...p }));
    if (verifiedMove.capturedPieces) {
      newPieces = newPieces.filter(p => !verifiedMove.capturedPieces!.find(c => c.row === p.row && c.col === p.col));
    }
    const mp = newPieces.find(p => p.row === verifiedMove.fromRow && p.col === verifiedMove.fromCol);
    if (!mp) return;
    mp.row = verifiedMove.toRow; mp.col = verifiedMove.toCol;
    if (mp.color === 'red' && mp.row === gameState.boardSize-1) mp.isKing = true;
    if (mp.color === 'black' && mp.row === 0) mp.isKing = true;

    const capturedRed = gameState.capturedRed + (verifiedMove.capturedPieces?.filter(c => {
      const p = gameState.pieces.find(pp => pp.row === c.row && pp.col === c.col);
      return p?.color === 'red';
    }).length || 0);
    const capturedBlack = gameState.capturedBlack + (verifiedMove.capturedPieces?.filter(c => {
      const p = gameState.pieces.find(pp => pp.row === c.row && pp.col === c.col);
      return p?.color === 'black';
    }).length || 0);

    const nextTurn: PieceColor = gameState.currentTurn === 'red' ? 'black' : 'red';
    const { over, winner } = checkGameOver(newPieces, nextTurn, gameState.boardSize, gameState.consecutiveDraws);

    if (over && currentUser) {
      // ══════════════════════════════════════════════════════════════════════
      // GARDE ANTI-DOUBLE-RÈGLEMENT FINANCIER
      // financialsSettled garantit qu'on ne règle les finances QU'UNE SEULE FOIS
      // même si makeMove est appelé plusieurs fois en fin de partie
      // ══════════════════════════════════════════════════════════════════════
      if (gameState.financialsSettled) {
        console.warn('[Finance] ⚠️ Règlement déjà effectué — double appel ignoré');
        return;
      }

      if (gameState.mode === 'ai') {
        // ══════════════════════════════════════════════════════════════
        // MATCH IA : SUPPRESSION IMMÉDIATE — aucune trace conservée
        // ══════════════════════════════════════════════════════════════
        MatchService.deleteFinished(gameState.matchId);
        ChatService.deleteByMatch(gameState.matchId);
        if (winner === gameState.playerColor) {
          get().addNotification({ type: 'win', title: 'Victoire vs IA! 🏆', message: `Vous avez battu l'IA (${gameState.aiDifficulty}) — Partie gratuite` });
        } else if (winner && winner !== 'draw') {
          get().addNotification({ type: 'loss', title: 'Défaite vs IA', message: `L'IA (${gameState.aiDifficulty}) vous a battu — Réessayez!` });
        } else {
          get().addNotification({ type: 'system', title: 'Match nul vs IA 🤝', message: 'Égalité parfaite contre l\'IA!' });
        }

      } else if (gameState.betAmount > 0 && gameState.betDeducted) {
        // ══════════════════════════════════════════════════════════════
        // MATCH EN LIGNE / DÉFI PAYANT
        // betDeducted = true → mise déjà retirée dans initGame
        // On calcule et verse UNIQUEMENT les gains ici (jamais une 2e déduction)
        // ══════════════════════════════════════════════════════════════
        const feeRate = adminSettings.platformFee / 100;
        const totalFees = gameState.betAmount * feeRate * 2; // 2% × 2 joueurs
        const prize = gameState.betAmount * 2 - totalFees;   // gain net du gagnant
        const isVirtual = gameState.useVirtualBet;           // flag fiable depuis initGame

        if (winner === gameState.playerColor) {
          // ✅ VICTOIRE — créditer les gains (mise adversaire - frais)
          if (isVirtual) {
            const newVirt = (currentUser.virtualBalanceCDF) + prize;
            const updatedUser = {
              ...currentUser,
              virtualBalanceCDF: newVirt,
              totalWins: currentUser.totalWins + 1,
            };
            set({ currentUser: updatedUser });
            PlayerService.update(currentUser.id, {
              virtualBalanceCDF: newVirt,
              totalWins: updatedUser.totalWins,
            });
            get().addNotification({
              type: 'win', title: '🏆 Victoire! (Virtuel)',
              message: `+${prize.toLocaleString()} ${gameState.currency} virtuels crédités!`,
              amount: prize,
            });
            // Gains virtuels → jamais de commission admin
          } else {
            // Créditer le gain réel (updateBalance ajoute, pas soustrait)
            get().updateBalance(
              prize,
              'win',
              `Victoire — gain net: ${prize.toLocaleString()} ${gameState.currency}`,
              gameState.currency
            );
            get().addNotification({
              type: 'win', title: '🏆 Victoire!',
              message: `+${prize.toLocaleString()} ${gameState.currency} crédités sur votre wallet!`,
              amount: prize,
            });
            // ✅ Commission admin sur matchs réels UNIQUEMENT
            if (totalFees > 0) {
              AdminWalletService.collectFee(totalFees, gameState.currency, gameState.matchId);
            }
          }
        } else if (winner && winner !== 'draw') {
          // ❌ DÉFAITE — mise déjà déduite dans initGame, on enregistre juste la stat
          if (isVirtual) {
            const updatedUser = { ...currentUser, totalLosses: currentUser.totalLosses + 1 };
            set({ currentUser: updatedUser });
            PlayerService.update(currentUser.id, { totalLosses: updatedUser.totalLosses });
            get().addNotification({
              type: 'loss', title: 'Défaite (Virtuel)',
              message: `Mise de ${gameState.betAmount.toLocaleString()} ${gameState.currency} virtuels perdue`,
              amount: gameState.betAmount,
            });
            // Pas de commission admin sur wallet virtuel
          } else {
            // Mise déjà déduite → juste enregistrer la transaction de perte et les stats
            const newBal = currentUser.balance; // balance déjà à jour (déduit dans initGame)
            const updatedUser = {
              ...currentUser,
              totalLosses: currentUser.totalLosses + 1,
            };
            set({ currentUser: updatedUser });
            PlayerService.update(currentUser.id, {
              balance: newBal,
              totalLosses: updatedUser.totalLosses,
            });
            // Transaction de perte pour l'historique wallet
            TransactionService.create({
              playerId: currentUser.id,
              type: 'loss',
              amount: gameState.betAmount,
              currency: gameState.currency,
              description: `Défaite — mise perdue: ${gameState.betAmount.toLocaleString()} ${gameState.currency}`,
              status: 'completed',
              method: null,
            });
            get().addNotification({
              type: 'loss', title: 'Défaite',
              message: `Mise de ${gameState.betAmount.toLocaleString()} ${gameState.currency} perdue`,
              amount: gameState.betAmount,
            });
            // Commission admin sur match réel (même en cas de défaite)
            if (totalFees > 0) {
              AdminWalletService.collectFee(totalFees, gameState.currency, gameState.matchId);
            }
          }
        } else if (winner === 'draw') {
          // 🤝 MATCH NUL — restituer la mise (sans frais)
          if (isVirtual) {
            const updatedUser = {
              ...currentUser,
              virtualBalanceCDF: currentUser.virtualBalanceCDF + gameState.betAmount,
              totalDraws: currentUser.totalDraws + 1,
            };
            set({ currentUser: updatedUser });
            PlayerService.update(currentUser.id, {
              virtualBalanceCDF: updatedUser.virtualBalanceCDF,
              totalDraws: updatedUser.totalDraws,
            });
          } else {
            // Rembourser la mise en cas de nul (sans frais de plateforme)
            get().updateBalance(
              gameState.betAmount,
              'win',
              `Match nul — mise remboursée: ${gameState.betAmount.toLocaleString()} ${gameState.currency}`,
              gameState.currency
            );
          }
          get().addNotification({
            type: 'system', title: '🤝 Match nul',
            message: `Votre mise de ${gameState.betAmount.toLocaleString()} ${gameState.currency} est remboursée.`,
          });
        }

        // Suppression de l'historique du match en ligne après fin
        MatchService.deleteFinished(gameState.matchId);
        ChatService.deleteByMatch(gameState.matchId);

      } else if (gameState.betAmount === 0 || !gameState.betDeducted) {
        // Match sans mise — pas de règlement financier, juste notification
        if (winner === gameState.playerColor) {
          get().addNotification({ type: 'win', title: '🏆 Victoire!', message: 'Vous avez gagné ce match!' });
        } else if (winner && winner !== 'draw') {
          get().addNotification({ type: 'loss', title: 'Défaite', message: 'Vous avez perdu ce match.' });
        } else {
          get().addNotification({ type: 'system', title: '🤝 Match nul', message: 'Égalité!' });
        }
        MatchService.deleteFinished(gameState.matchId);
        ChatService.deleteByMatch(gameState.matchId);
      }
    }

    const newConsecDraws = winner === 'draw' ? gameState.consecutiveDraws + 1 : 0;

    set({
      gameState: {
        ...gameState,
        pieces: newPieces,
        currentTurn: nextTurn,
        selectedPiece: null,
        validMoves: [],
        gameOver: over,
        winner,
        capturedRed,
        capturedBlack,
        playerTimeLeft: gameState.timePerTurn,
        moveHistory: [...gameState.moveHistory, verifiedMove],
        consecutiveDraws: newConsecDraws,
        // ✅ Marquer les finances comme réglées si la partie est terminée
        // Empêche tout double appel financier si makeMove est rappelé
        financialsSettled: over ? true : gameState.financialsSettled,
      },
    });

    // ── Broadcaster le coup via Supabase Realtime (mode en ligne/défi) ──
    if (gameState.mode !== 'ai' && currentUser) {
      // ✅ Créer un coup signé (anti-triche) — avec les données VÉRIFIÉES localement
      const validatedMoveData = createValidatedMove(
        verifiedMove,           // ← coup vérifié localement (pas celui reçu)
        currentUser.id,
        gameState.matchId,
        gameState.pieces,       // plateau AVANT le coup (pour le hash)
      );

      // Broadcaster le coup signé vers l'adversaire
      broadcastMove(gameState.matchId, {
        matchId: gameState.matchId,
        playerId: currentUser.id,
        fromRow: verifiedMove.fromRow,
        fromCol: verifiedMove.fromCol,
        toRow: verifiedMove.toRow,
        toCol: verifiedMove.toCol,
        capturedPieces: verifiedMove.capturedPieces, // ← captures VÉRIFIÉES
        timestamp: validatedMoveData.timestamp,
        // Champs anti-triche
        nonce: validatedMoveData.nonce,
        boardHash: validatedMoveData.boardHash,
        signature: validatedMoveData.signature,
      } as RealtimeMove);

      // Broadcaster l'état complet pour réconciliation
      broadcastMatchState(gameState.matchId, {
        matchId: gameState.matchId,
        playerId: currentUser.id,
        boardState: JSON.stringify(newPieces),
        currentTurn: nextTurn,
        consecutiveDraws: newConsecDraws,
        gameOver: over,
        winner: winner,
        timestamp: new Date().toISOString(),
      } as MatchStateSync);

      // Désabonner si la partie est terminée
      if (over) {
        setTimeout(() => unsubscribeFromMatch(gameState.matchId), 3000);
        set({ realtimeMatchActive: false });
      }
    }

    if (!over && gameState.mode === 'ai' && nextTurn !== gameState.playerColor) {
      const delay = { simple:300, easy:500, normal:700, hard:950, extreme:1300 }[gameState.aiDifficulty] || 700;
      setTimeout(() => {
        const st = get().gameState;
        if (!st || st.gameOver) return;
        const aiColor: PieceColor = st.playerColor === 'red' ? 'black' : 'red';
        const aiMv = getAIMove(st.pieces, aiColor, st.boardSize, st.aiDifficulty, st.consecutiveDraws);
        if (aiMv) get().makeMove(aiMv);
      }, delay + Math.random() * 300);
    }

    // ── En ligne/défi : simuler le coup de l'adversaire après un délai ──
    // (En production réelle, ce coup viendrait via Supabase Realtime de l'autre client)
    if (!over && (gameState.mode === 'online' || gameState.mode === 'challenge') && nextTurn !== gameState.playerColor) {
      const opponentColor: PieceColor = gameState.playerColor === 'red' ? 'black' : 'red';
      const delay = 1200 + Math.random() * 1500; // délai humain simulé
      setTimeout(() => {
        const st = get().gameState;
        if (!st || st.gameOver || st.currentTurn !== opponentColor) return;
        // Simule le coup adverse (IA niveau normal pour l'adversaire en ligne)
        const oppMv = getAIMove(st.pieces, opponentColor, st.boardSize, 'normal', st.consecutiveDraws);
        if (oppMv) get().makeMove(oppMv);
      }, delay);
    }
  },

  aiMove: () => {
    const { gameState } = get();
    if (!gameState) return;
    const aiColor: PieceColor = gameState.playerColor === 'red' ? 'black' : 'red';
    const mv = getAIMove(gameState.pieces, aiColor, gameState.boardSize, gameState.aiDifficulty, gameState.consecutiveDraws);
    if (mv) get().makeMove(mv);
  },

  // ── Chat ──────────────────────────────────────────────────────────────────
  addChatMessage: async (content) => {
    const { currentUser, chatMessages, gameState, realtimeMatchActive } = get();
    if (!currentUser) return;

    const msgId = uuidv4();
    const senderName = `${currentUser.firstName} ${currentUser.name}`;
    const msg: ChatMessage = {
      id: msgId,
      senderId: currentUser.id,
      senderName,
      content,
      timestamp: new Date(),
    };
    set({ chatMessages: [...chatMessages, msg] });

    if (gameState) {
      const chatData: RealtimeChatMessage = {
        id: msgId,
        matchId: gameState.matchId,
        senderId: currentUser.id,
        senderName,
        content,
        createdAt: new Date().toISOString(),
      };

      if (realtimeMatchActive) {
        // ✅ Mode Realtime : broadcaster via Supabase Channel (instantané)
        await broadcastChatMessage(gameState.matchId, chatData);
      }

      // Sauvegarder en DB pour persistance (mode online/challenge uniquement)
      if (gameState.mode !== 'ai') {
        await ChatService.create({
          matchId: gameState.matchId,
          senderId: currentUser.id,
          senderName,
          content,
        });
      }

      // Polling de secours uniquement si Realtime non actif
      if (!realtimeMatchActive && gameState.mode !== 'ai') {
        get().pollChatMessages();
      }
    }
  },

  // Polling des messages chat (fallback si Realtime indisponible)
  pollChatMessages: async () => {
    const { gameState, currentUser } = get();
    if (!gameState || !currentUser || gameState.mode === 'ai') return;

    // Charger les messages depuis la DB locale
    const dbMessages = await ChatService.getByMatch(gameState.matchId);
    const storeMessages = get().chatMessages;

    // Ajouter uniquement les nouveaux messages de l'adversaire
    const newMessages = dbMessages.filter(dm =>
      dm.senderId !== currentUser.id &&
      !storeMessages.find(sm => sm.id === dm.id)
    );

    if (newMessages.length > 0) {
      const converted: ChatMessage[] = newMessages.map(m => ({
        id: m.id,
        senderId: m.senderId,
        senderName: m.senderName,
        content: m.content,
        timestamp: new Date(m.createdAt),
      }));
      set(s => ({
        chatMessages: [...s.chatMessages, ...converted],
        unreadMessages: s.chatOpen ? 0 : s.unreadMessages + converted.length,
      }));
    }
  },

  toggleChat: () => set(s => ({ chatOpen: !s.chatOpen, unreadMessages: !s.chatOpen ? 0 : s.unreadMessages })),

  // ── Notifications ─────────────────────────────────────────────────────────
  addNotification: async (notif) => {
    const { currentUser } = get();
    const newNotif: Notification = { ...notif, id: uuidv4(), timestamp: new Date(), read: false };
    set(s => ({ notifications: [newNotif, ...s.notifications] }));

    if (currentUser) {
      await NotificationService.create({
        playerId: currentUser.id,
        type: notif.type,
        title: notif.title,
        message: notif.message,
        fromPlayer: notif.fromPlayer || null,
        amount: notif.amount || null,
        matchId: notif.matchId || null,
      });
    }
  },

  markNotificationsRead: async () => {
    const { currentUser } = get();
    set(s => ({ notifications: s.notifications.map(n => ({ ...n, read: true })), unreadMessages: 0 }));
    if (currentUser) await NotificationService.markAllRead(currentUser.id);
  },

  loadNotifications: async () => {
    const { currentUser } = get();
    if (!currentUser) return;
    const notifs = await NotificationService.getByPlayer(currentUser.id);
    set({ notifications: notifs.map(dbNotificationToStore) });
  },

  // ── Wallet ────────────────────────────────────────────────────────────────
  updateBalance: async (amount, type, description, currency = 'CDF') => {
    const { currentUser } = get();
    if (!currentUser) return;
    const newBalance = Math.max(0, currentUser.balance + amount);
    const updatedUser: Player = {
      ...currentUser,
      balance: newBalance,
      totalWins: type === 'win' ? currentUser.totalWins + 1 : currentUser.totalWins,
      totalLosses: type === 'loss' ? currentUser.totalLosses + 1 : currentUser.totalLosses,
      totalEarnings: type === 'win' ? currentUser.totalEarnings + amount : currentUser.totalEarnings,
    };
    set({ currentUser: updatedUser });

    // Save to DB
    await PlayerService.update(currentUser.id, {
      balance: newBalance,
      totalWins: updatedUser.totalWins,
      totalLosses: updatedUser.totalLosses,
      totalEarnings: updatedUser.totalEarnings,
    });
    await TransactionService.create({
      playerId: currentUser.id,
      type,
      amount,
      currency,
      description,
      status: 'completed',
      method: null,
    });
    // Reload transactions
    await get().loadTransactions();
  },

  deposit: async (amount, method, currency) => {
    await get().updateBalance(amount, 'deposit', `Dépôt via ${method}`, currency);
    get().addNotification({ type: 'deposit', title: 'Dépôt réussi ✅', message: `${amount.toLocaleString()} ${currency} ajoutés à votre wallet`, amount });
  },

  withdraw: async (amount, method, currency) => {
    const { currentUser } = get();
    if (!currentUser || currentUser.balance < amount) return;
    await get().updateBalance(-amount, 'withdraw', `Retrait via ${method}`, currency);
    get().addNotification({ type: 'withdraw', title: 'Retrait en cours ⏳', message: `${amount.toLocaleString()} ${currency} en cours de traitement`, amount });
  },

  loadTransactions: async () => {
    const { currentUser } = get();
    if (!currentUser) return;
    const txs = await TransactionService.getByPlayer(currentUser.id);
    set({ transactions: txs.map(dbTransactionToStore) });
  },

  // ── Challenges ────────────────────────────────────────────────────────────
  sendChallenge: async (toPlayer, betAmount, currency, pieceCount, boardSize, timePerTurn, useVirtual = false, playerPieceColor?, opponentPieceColor?, is3D?) => {
    const { currentUser, adminSettings } = get();
    if (!currentUser) return;

    // Vérification solde avant envoi du défi
    const amtCDF = currency === 'USD' ? betAmount * adminSettings.cdfRate : betAmount;
    if (useVirtual) {
      if (currentUser.virtualBalanceCDF < amtCDF) return;
    } else {
      if (currentUser.balance < amtCDF) return;
    }

    const challenge = await ChallengeService.create({
      fromPlayerId: currentUser.id,
      toPlayerId: toPlayer.id,
      fromPlayerName: `${currentUser.firstName} ${currentUser.name}`,
      betAmount,
      currency,
      pieceCount,
      boardSize,
      timePerTurn,
    });
    const storeChallenge = dbChallengeToStore(challenge);
    set(s => ({ challenges: [storeChallenge, ...s.challenges] }));

    // Notif pour l'émetteur
    get().addNotification({
      type: 'challenge',
      title: '⚔️ Défi envoyé!',
      message: `Défi envoyé à ${toPlayer.name} — Mise: ${betAmount.toLocaleString()} ${currency} — En attente de réponse`,
      fromPlayer: toPlayer.name,
      matchId: challenge.id,
    });

    // ✅ Sauvegarder le défi dans localStorage de l'adversaire (même appareil)
    // En production multi-appareils, le Realtime/Broadcast se charge de la livraison
    await NotificationService.create({
      playerId: toPlayer.id,
      type: 'challenge',
      title: `⚔️ Défi de ${currentUser.firstName} ${currentUser.name}!`,
      message: `Mise: ${betAmount.toLocaleString()} ${currency} • ${boardSize}×${boardSize} • ${pieceCount} pions • ${timePerTurn}s/tour`,
      fromPlayer: `${currentUser.firstName} ${currentUser.name}`,
      amount: betAmount,
      matchId: challenge.id,
    });

    // ✅ Broadcaster via Supabase Realtime vers l'adversaire (temps réel)
    await broadcastChallenge(toPlayer.id, challenge);

    // ✅ Aussi sauvegarder le défi dans localStorage global pour que le polling le détecte
    const allChals = JSON.parse(localStorage.getItem('dames_challenges') || '[]') as ChallengeData[];
    if (!allChals.find((c: ChallengeData) => c.id === challenge.id)) {
      allChals.unshift(challenge);
      localStorage.setItem('dames_challenges', JSON.stringify(allChals));
    }

    // Lancer la partie du côté émetteur avec les options sauvegardées
    void playerPieceColor; void opponentPieceColor; void is3D; // utilisés côté ChallengeSetup
  },

  acceptChallenge: async (challengeId) => {
    const { challenges, currentUser, adminSettings } = get();
    const challenge = challenges.find(c => c.id === challengeId);
    if (!challenge || !currentUser) return;

    // Vérifier que l'acceptant a les fonds suffisants (solde réel ou virtuel)
    const amtCDF = challenge.currency === 'USD'
      ? challenge.betAmount * adminSettings.cdfRate
      : challenge.betAmount;

    const hasReal    = currentUser.balance >= amtCDF;
    const hasVirtual = currentUser.virtualBalanceCDF >= amtCDF;
    if (!hasReal && !hasVirtual) {
      get().addNotification({
        type: 'system',
        title: '⚠️ Solde insuffisant',
        message: `Vous n'avez pas assez de fonds pour accepter ce défi. Mise requise: ${challenge.betAmount.toLocaleString()} ${challenge.currency}`,
      });
      return;
    }

    // Utiliser virtuel si pas assez de réel
    const useVirtual = !hasReal && hasVirtual;

    await ChallengeService.updateStatus(challengeId, 'accepted');
    set(s => ({
      challenges: s.challenges.map(c =>
        c.id === challengeId ? { ...c, status: 'accepted' as const } : c
      ),
    }));

    // ✅ Broadcaster l'acceptation vers l'émetteur du défi (temps réel)
    await broadcastChallengeUpdate(challenge.fromPlayerId, challengeId, 'accepted');

    // Notifier les deux joueurs
    get().addNotification({
      type: 'challenge',
      title: '✅ Défi accepté!',
      message: `Vous avez accepté le défi de ${challenge.fromPlayer}. La partie commence!`,
      fromPlayer: challenge.fromPlayer,
    });

    // Lancer la partie pour l'acceptant
    // L'acceptant joue 'red' (rouge commence en premier — avantage à l'acceptant)
    // L'émetteur du défi jouera 'black' de son côté
    get().initGame('challenge', {
      betAmount: challenge.betAmount,
      currency: challenge.currency,
      pieceCount: challenge.pieceCount,
      boardSize: challenge.boardSize,
      timePerTurn: challenge.timePerTurn,
      opponentName: challenge.fromPlayer,
      playerColor: 'red',   // ← l'acceptant contrôle les pions rouges (joue en premier)
      useVirtual,
    });
  },

  declineChallenge: async (challengeId) => {
    const { challenges } = get();
    const challenge = challenges.find(c => c.id === challengeId);
    await ChallengeService.updateStatus(challengeId, 'declined');
    set(s => ({ challenges: s.challenges.map(c => c.id === challengeId ? { ...c, status: 'declined' } : c) }));
    // ✅ Broadcaster le refus vers l'émetteur
    if (challenge) {
      await broadcastChallengeUpdate(challenge.fromPlayerId, challengeId, 'declined');
    }
  },

  loadChallenges: async () => {
    const { currentUser } = get();
    if (!currentUser) return;
    const challenges = await ChallengeService.getByPlayer(currentUser.id);
    set({ challenges: challenges.map(dbChallengeToStore) });
  },

  // ── Online Players ────────────────────────────────────────────────────────
  loadOnlinePlayers: async () => {
    const players = await PlayerService.getOnlinePlayers();
    const mapped: OnlinePlayer[] = players.map((p, i) => ({
      id: p.id,
      name: `${p.firstName} ${p.lastName}`,
      wins: p.totalWins,
      isOnline: p.isOnline,
      avatar: p.avatar,
      rank: i + 1,
      earnings: p.totalEarnings,
    }));
    set({ onlinePlayers: mapped });
  },

  loadLeaderboard: async () => {
    const players = await PlayerService.getLeaderboard();
    const mapped: OnlinePlayer[] = players.map((p, i) => ({
      id: p.id,
      name: `${p.firstName} ${p.lastName}`,
      wins: p.totalWins,
      isOnline: p.isOnline,
      avatar: p.avatar,
      rank: i + 1,
      earnings: p.totalEarnings,
    }));
    set({ leaderboard: mapped });
  },

  // ── Admin ─────────────────────────────────────────────────────────────────
  loadAdminSettings: async () => {
    const settings = await AdminService.getSettings();
    set({
      adminSettings: {
        aiMatchTime: settings.aiMatchTime,
        challengeMatchTime: settings.challengeMatchTime,
        platformFee: settings.platformFee,
        maxBet: settings.maxBet,
        minBet: settings.minBet,
        cdfRate: settings.cdfRate,
        usdRate: settings.usdRate,
        defaultCurrency: settings.defaultCurrency,
      },
    });
  },

  updateAdminSettings: async (settings) => {
    set(s => ({ adminSettings: { ...s.adminSettings, ...settings } }));
    await AdminService.updateSettings({
      aiMatchTime: settings.aiMatchTime,
      challengeMatchTime: settings.challengeMatchTime,
      platformFee: settings.platformFee,
      maxBet: settings.maxBet,
      minBet: settings.minBet,
      cdfRate: settings.cdfRate,
      usdRate: settings.usdRate,
      defaultCurrency: settings.defaultCurrency,
    });
  },

  // ── Misc ──────────────────────────────────────────────────────────────────
  // ── Abandon Game ──────────────────────────────────────────────────────────
  abandonGame: () => {
    const { gameState, currentUser, adminSettings } = get();
    if (!gameState || gameState.gameOver) return;

    // ══════════════════════════════════════════════════════════════════════
    // GARDE ANTI-DOUBLE-DÉDUCTION
    // Si les finances sont déjà réglées → abandon sans impact financier
    // ══════════════════════════════════════════════════════════════════════
    if (gameState.financialsSettled) {
      console.warn('[Finance] ⚠️ Abandon après règlement déjà effectué — pas de nouvelle déduction');
      const opponentColor: PieceColor = gameState.playerColor === 'red' ? 'black' : 'red';
      set({ gameState: { ...gameState, gameOver: true, winner: opponentColor, selectedPiece: null, validMoves: [] } });
      return;
    }

    if (gameState.mode === 'ai') {
      // ── IA : abandon gratuit, aucune pénalité ──────────────────────────
      MatchService.deleteFinished(gameState.matchId);
      ChatService.deleteByMatch(gameState.matchId);
      get().addNotification({
        type: 'system',
        title: 'Partie abandonnée',
        message: 'Vous avez abandonné contre l\'IA — Aucune pénalité.',
      });

    } else if (gameState.betAmount > 0 && gameState.betDeducted && currentUser) {
      // ── Mise payante ET mise déjà déduite dans initGame ────────────────
      // La mise a été retirée une seule fois dans initGame (betDeducted = true)
      // Ici on SEULEMENT enregistre la transaction de perte et la commission
      // PAS de nouvelle soustraction du solde (évite la double déduction)
      const feeRate = adminSettings.platformFee / 100;
      const totalFees = gameState.betAmount * feeRate * 2;
      const prize = gameState.betAmount * 2 - totalFees;
      const isVirtual = gameState.useVirtualBet;

      if (isVirtual) {
        // Wallet virtuel : mise perdue → juste màj les stats
        const updatedUser = { ...currentUser, totalLosses: currentUser.totalLosses + 1 };
        set({ currentUser: updatedUser });
        PlayerService.update(currentUser.id, { totalLosses: updatedUser.totalLosses });
        get().addNotification({
          type: 'loss',
          title: '🚩 Partie abandonnée (Virtuel)',
          message: `Mise virtuelle de ${gameState.betAmount.toLocaleString()} ${gameState.currency} perdue — L'adversaire remporte ${prize.toLocaleString()}.`,
          amount: gameState.betAmount,
        });
        // Pas de commission admin sur wallet virtuel

      } else {
        // Wallet réel : mise déjà déduite dans initGame
        // On enregistre JUSTE la transaction d'abandon dans l'historique
        TransactionService.create({
          playerId: currentUser.id,
          type: 'loss',
          amount: gameState.betAmount,
          currency: gameState.currency,
          description: `Abandon match — mise perdue: ${gameState.betAmount.toLocaleString()} ${gameState.currency}`,
          status: 'completed',
          method: null,
        });
        // Mise à jour stats uniquement (balance pas touchée — déjà déduite)
        const updatedUser = { ...currentUser, totalLosses: currentUser.totalLosses + 1 };
        set({ currentUser: updatedUser });
        PlayerService.update(currentUser.id, { totalLosses: updatedUser.totalLosses });

        get().addNotification({
          type: 'loss',
          title: '🚩 Partie abandonnée',
          message: `Mise de ${gameState.betAmount.toLocaleString()} ${gameState.currency} perdue. L'adversaire remporte ${prize.toLocaleString()} ${gameState.currency}.`,
          amount: gameState.betAmount,
        });
        // ✅ Commission admin sur abandon (match réel)
        if (totalFees > 0) {
          AdminWalletService.collectFee(totalFees, gameState.currency, gameState.matchId);
        }
      }

      // Suppression historique match après abandon
      MatchService.deleteFinished(gameState.matchId);
      ChatService.deleteByMatch(gameState.matchId);

    } else {
      // Match sans mise (betAmount = 0 ou betDeducted = false) — abandon neutre
      get().addNotification({
        type: 'system',
        title: '🚩 Partie abandonnée',
        message: 'Vous avez abandonné cette partie.',
      });
      MatchService.deleteFinished(gameState.matchId);
      ChatService.deleteByMatch(gameState.matchId);
    }

    // Marquer la partie comme terminée (défaite pour l'abandonnant)
    const opponentColor: PieceColor = gameState.playerColor === 'red' ? 'black' : 'red';
    set({
      gameState: {
        ...gameState,
        gameOver: true,
        winner: opponentColor,
        selectedPiece: null,
        validMoves: [],
        financialsSettled: true, // ✅ Empêche tout nouveau règlement financier
      },
    });
  },

  setAIDifficulty: (diff) => set({ aiDifficulty: diff }),

  convertAmount: (amount, from, to) => {
    const { adminSettings } = get();
    if (from === to) return amount;
    if (from === 'USD' && to === 'CDF') return amount * adminSettings.cdfRate;
    if (from === 'CDF' && to === 'USD') return amount / adminSettings.cdfRate;
    return amount;
  },

  decrementTimer: () => {
    const { gameState } = get();
    if (!gameState || gameState.gameOver) return;
    const isPlayerTurn = gameState.currentTurn === gameState.playerColor;
    if (isPlayerTurn) {
      const newTime = gameState.playerTimeLeft - 1;
      if (newTime <= 0) {
        set({ gameState: { ...gameState, playerTimeLeft: gameState.timePerTurn, currentTurn: gameState.playerColor === 'red' ? 'black' : 'red' } });
        if (gameState.mode === 'ai') setTimeout(() => get().aiMove(), 500);
      } else set({ gameState: { ...gameState, playerTimeLeft: newTime } });
    } else {
      const newTime = gameState.opponentTimeLeft - 1;
      if (newTime <= 0) set({ gameState: { ...gameState, opponentTimeLeft: gameState.timePerTurn, currentTurn: gameState.currentTurn === 'red' ? 'black' : 'red' } });
      else set({ gameState: { ...gameState, opponentTimeLeft: newTime } });
    }
  },
}));

export { getValidMoves, initPieces, getAIMove };
