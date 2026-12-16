// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ImperionAuth} from "./governance/ImperionAuth.sol";
import {IChainlinkFeed, IERC20Meta} from "./interfaces/IMorpho.sol";

/// @title MarginAssets
/// @notice The Robinhood stock tokens a swap may hold as margin next to USDG, each valued on its Chainlink feed. A token
///         counts at its price less a haircut; while its feed is older than the heartbeat (a 24/5 feed over a weekend,
///         or a feed that stopped) it counts with the larger stale haircut instead. A feed that does not answer at
///         all counts as zero, and a liquidation then leaves that token with its owner rather than sell it blind.
///         Prices are turned into USDG with the USDG / USD feed while it answers sensibly, one to one otherwise.
///         The timelock lists tokens; the guardian can stop new deposits of one at once.
contract MarginAssets is ImperionAuth {
    uint16 public constant MIN_HAIRCUT_BPS = 500;
    uint16 public constant MAX_HAIRCUT_BPS = 8000;
    uint32 public constant MIN_HEARTBEAT = 1 hours;
    uint32 public constant MAX_HEARTBEAT = 4 days;
    uint256 internal constant USDG_UNIT = 1e6;

    struct Asset {
        bool listed;
        bool paused; // no new deposits
        uint8 decimals;
        uint8 feedDecimals;
        uint16 haircutBps;
        uint16 staleHaircutBps;
        uint32 heartbeat;
        address feed;
    }

    address public immutable usdgFeed;
    uint8 internal immutable _usdgFeedDecimals;
    mapping(address token => Asset) internal _assets;
    address[] public tokens;

    event Listed(address indexed token, address feed, uint32 heartbeat, uint16 haircutBps, uint16 staleHaircutBps);
    event Delisted(address indexed token);
    event Paused(address indexed token, bool paused);

    error NoCode(address account);
    error BadFeed(address feed);
    error BadParams();
    error NotListed(address token);

    constructor(address owner_, address guardian_, address usdgFeed_) ImperionAuth(owner_, guardian_) {
        if (usdgFeed_ == address(0)) revert ZeroAddress();
        usdgFeed = usdgFeed_;
        _usdgFeedDecimals = _checkFeed(usdgFeed_);
    }

    /// @notice List a token or change its settings. The token and feed must have code and the feed must answer now.
    function list(address token, address feed, uint32 heartbeat, uint16 haircutBps, uint16 staleHaircutBps) external onlyOwner {
        if (token.code.length == 0) revert NoCode(token);
        if (heartbeat < MIN_HEARTBEAT || heartbeat > MAX_HEARTBEAT) revert BadParams();
        if (haircutBps < MIN_HAIRCUT_BPS || staleHaircutBps < haircutBps || staleHaircutBps > MAX_HAIRCUT_BPS) revert BadParams();
        uint8 fd = _checkFeed(feed);
        Asset storage a = _assets[token];
        if (a.feed == address(0)) tokens.push(token);
        a.listed = true;
        a.decimals = IERC20Meta(token).decimals();
        a.feedDecimals = fd;
        a.feed = feed;
        a.heartbeat = heartbeat;
        a.haircutBps = haircutBps;
        a.staleHaircutBps = staleHaircutBps;
        emit Listed(token, feed, heartbeat, haircutBps, staleHaircutBps);
    }

    /// @notice Delisted tokens take no new deposits; what is held keeps its value.
    function delist(address token) external onlyOwner {
        if (!_assets[token].listed) revert NotListed(token);
        _assets[token].listed = false;
        emit Delisted(token);
    }

    function setPaused(address token, bool paused) external onlyGuardian {
        if (_assets[token].feed == address(0)) revert NotListed(token);
        _assets[token].paused = paused;
        emit Paused(token, paused);
    }

    function asset(address token) external view returns (Asset memory) {
        return _assets[token];
    }

    function tokenCount() external view returns (uint256) {
        return tokens.length;
    }

    /// @notice Whether new margin of this token is taken.
    function accepts(address token) external view returns (bool) {
        Asset storage a = _assets[token];
        return a.listed && !a.paused;
    }

    /// @notice The USDG value of `amount` before any haircut, whether the feed is fresh, and whether it answered.
    function price(address token, uint256 amount) public view returns (uint256 usdgValue, bool fresh, bool ok) {
        Asset storage a = _assets[token];
        if (a.feed == address(0)) return (0, false, false);
        (bool good, uint256 answer, uint256 updatedAt) = _read(a.feed);
        if (!good) return (0, false, false);
        // amount * answer / 10^(decimals + feedDecimals) dollars, in USDG units
        usdgValue = Math.mulDiv(amount, answer * USDG_UNIT, 10 ** (uint256(a.decimals) + a.feedDecimals));
        (bool ug, uint256 u,) = _read(usdgFeed);
        uint256 one = 10 ** uint256(_usdgFeedDecimals);
        // a USDG price between 0.5 and 2 dollars is used, anything else is a broken feed and one to one is safer
        if (ug && u >= one / 2 && u <= one * 2) usdgValue = Math.mulDiv(usdgValue, one, u);
        fresh = block.timestamp - updatedAt <= a.heartbeat;
        ok = true;
    }

    /// @notice What `amount` counts for as margin: its value less the haircut (the stale one while the feed is old).
    function marginValue(address token, uint256 amount) external view returns (uint256) {
        (uint256 v, bool fresh, bool ok) = price(token, amount);
        if (!ok) return 0;
        Asset storage a = _assets[token];
        return Math.mulDiv(v, 10_000 - (fresh ? a.haircutBps : a.staleHaircutBps), 10_000);
    }

    function _read(address feed) internal view returns (bool ok, uint256 answer, uint256 updatedAt) {
        if (feed.code.length == 0) return (false, 0, 0);
        try IChainlinkFeed(feed).latestRoundData() returns (uint80 id, int256 a, uint256, uint256 u, uint80 answeredIn) {
            if (a > 0 && u != 0 && u <= block.timestamp && answeredIn >= id) return (true, uint256(a), u);
        } catch {}
        return (false, 0, 0);
    }

    function _checkFeed(address feed) internal view returns (uint8 dec) {
        if (feed.code.length == 0) revert NoCode(feed);
        try IChainlinkFeed(feed).decimals() returns (uint8 d) {
            dec = d;
        } catch {
            revert BadFeed(feed);
        }
        (bool ok,,) = _read(feed);
        if (!ok || dec > 18) revert BadFeed(feed);
    }
}
