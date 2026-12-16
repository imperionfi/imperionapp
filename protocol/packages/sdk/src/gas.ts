// Gas for a call that goes through Imperion is not the same in every block, so an estimate taken in one block can be
// too little in the next. Two things move it, both traced on a fork of Robinhood Chain with a 30 day lock:
//   - Imperion reads Morpho's market with interest accrued to the block. In the second Morpho itself last accrued the
//     market (the second of the wallet's own borrow, or of anyone else's trade there) nothing is left to accrue and
//     the rate model is never asked; a second later it is asked at every read. The lock: 515,862 gas, then 559,010.
//   - The rate oracle writes a new observation once the last one is 7.5 minutes old (a 48th of its 6 hour window).
//     The lock that lands on that second: 587,255.
// A wallet that estimates in the cheap second and lands a second later runs out of gas with no revert reason. So a
// call sent on its own is estimated only after the calls before it have landed, and given room for the dearer block.

/** The gas limit to send with a call whose estimate is `estimate`: a quarter more, plus 60,000. That covers the
 *  dearest block a call can land in from the cheapest it can be estimated in (the lock: 520,848 estimated, 587,255
 *  used). Gas a call does not use is not paid for. */
export const gasWithRoom = (estimate: bigint): bigint => estimate + estimate / 4n + 60_000n;
