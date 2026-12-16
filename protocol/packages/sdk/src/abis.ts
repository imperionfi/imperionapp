// The parts of external contracts Imperion reads, as viem ABIs. Imperion's own contract ABIs are in imperion-abis.ts.
import { parseAbi } from "viem";

const MARKET_PARAMS = "(address loanToken, address collateralToken, address oracle, address irm, uint256 lltv)";
const MARKET = "(uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)";

export const MorphoAbi = parseAbi([
  `function market(bytes32 id) view returns ${MARKET}`,
  `function idToMarketParams(bytes32 id) view returns ${MARKET_PARAMS}`,
  "function position(bytes32 id, address user) view returns (uint256 supplyShares, uint128 borrowShares, uint128 collateral)",
  "function owner() view returns (address)",
  "function feeRecipient() view returns (address)",
  "function isIrmEnabled(address irm) view returns (bool)",
  `function accrueInterest(${MARKET_PARAMS} marketParams)`,
  `function supplyCollateral(${MARKET_PARAMS} marketParams, uint256 assets, address onBehalf, bytes data)`,
  `function borrow(${MARKET_PARAMS} marketParams, uint256 assets, uint256 shares, address onBehalf, address receiver) returns (uint256 assetsBorrowed, uint256 sharesBorrowed)`,
  `event CreateMarket(bytes32 indexed id, ${MARKET_PARAMS} marketParams)`,
  "event SetFee(bytes32 indexed id, uint256 newFee)",
  "event Supply(bytes32 indexed id, address indexed caller, address indexed onBehalf, uint256 assets, uint256 shares)",
  "event Withdraw(bytes32 indexed id, address caller, address indexed onBehalf, address indexed receiver, uint256 assets, uint256 shares)",
  "event Borrow(bytes32 indexed id, address caller, address indexed onBehalf, address indexed receiver, uint256 assets, uint256 shares)",
  "event Repay(bytes32 indexed id, address indexed caller, address indexed onBehalf, uint256 assets, uint256 shares)",
  "event Liquidate(bytes32 indexed id, address indexed caller, address indexed borrower, uint256 repaidAssets, uint256 repaidShares, uint256 seizedAssets, uint256 badDebtAssets, uint256 badDebtShares)",
  "event AccrueInterest(bytes32 indexed id, uint256 prevBorrowRate, uint256 interest, uint256 feeShares)",
]);

/** A Morpho market's oracle: the price of one unit of collateral in loan token units, scaled by 1e36. */
export const MorphoOracleAbi = parseAbi(["function price() view returns (uint256)"]);

export const IrmAbi = parseAbi([
  `function borrowRateView(${MARKET_PARAMS} marketParams, ${MARKET} market) view returns (uint256)`,
  "function rateAtTarget(bytes32 id) view returns (int256)",
  "function MORPHO() view returns (address)",
]);

export const Erc20Abi = parseAbi([
  "function symbol() view returns (string)",
  "function name() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

export const FeedAbi = parseAbi([
  "function decimals() view returns (uint8)",
  "function description() view returns (string)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);
