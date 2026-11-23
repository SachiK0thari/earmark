// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IEarmark} from "./interfaces/IEarmark.sol";
import {IERC3009} from "./interfaces/IERC3009.sol";

/// @title Earmark
/// @notice Funded, per-task spending envelopes for AI agents on Aevum.
/// An owner sets tUSD8 aside for one task and names an agent key that holds nothing. The agent signs
/// payment intents; anyone may relay them. Every attempt, paid or refused, leaves a stored receipt.
/// @dev Singleton with a ledger per owner. No admin, no upgradeability, no owner of the contract.
/// Invariant: token.balanceOf(this) >= sum(freeBalance) + sum(budget - spent over open envelopes).
contract Earmark is IEarmark, EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Longest an envelope may stay open.
    uint256 public constant MAX_DURATION = 30 days;
    /// @notice Most scopes accepted by `openEnvelope`.
    uint256 public constant MAX_SCOPES = 32;
    /// @notice Gas forwarded to every token transfer from an envelope. A real tUSD8 transfer through its
    /// proxy uses about 24k, so this leaves 4x headroom while making the outcome independent of the
    /// relayer's gas limit.
    uint256 public constant TRANSFER_GAS = 100_000;

    bytes32 public constant PAYMENT_INTENT_TYPEHASH = keccak256(
        "PaymentIntent(uint256 envelopeId,address payee,uint256 amount,bytes32 resourceId,bytes32 quoteHash,bytes32 nonce,uint64 validAfter,uint64 validBefore)"
    );

    /// @notice The settlement token (tUSD8 on Aevum).
    IERC20 public immutable token;

    mapping(address owner => uint256) public freeBalance;
    mapping(address owner => bool) public frozen;
    mapping(uint256 id => Envelope) public envelopes;
    mapping(uint256 id => mapping(bytes32 scopeKey => bool)) public inScope;
    mapping(bytes32 digest => IntentStatus) public intentStatus;
    mapping(bytes32 digest => PaymentIntent) internal queued;
    mapping(bytes32 digest => uint256) internal queuedReceiptIndex;
    mapping(uint256 id => Receipt[]) internal receipts;
    mapping(address owner => uint256[]) internal envelopesOf;

    /// @notice Id of the most recently opened envelope. Ids start at 1.
    uint256 public envelopeCount;

    /// @param token_ The settlement token. Reverts if it has no code.
    constructor(IERC20 token_) EIP712("Earmark", "1") {
        if (address(token_).code.length == 0) revert TokenHasNoCode();
        token = token_;
    }

    // ---------------------------------------------------------------- balance

    /// @notice Deposits `amount` of the caller's tokens (needs an ERC-20 approval first).
    /// @param amount Amount in base units.
    function deposit(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 received = _pull(msg.sender, amount);
        freeBalance[msg.sender] += received;
        emit Deposited(msg.sender, msg.sender, received);
    }

    /// @notice Deposits for `from` with one EIP-3009 `ReceiveWithAuthorization` signature, so the owner
    /// pays no gas. Anyone may submit it; the funds are always credited to `from`.
    /// @param from Signer of the authorization and owner credited.
    /// @param value Amount in base units.
    /// @param validAfter Authorization start (token semantics).
    /// @param validBefore Authorization end (token semantics).
    /// @param nonce EIP-3009 nonce chosen by the signer.
    function depositWithAuthorization(
        address from,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        if (from == address(0)) revert ZeroAddress();
        if (value == 0) revert ZeroAmount();
        uint256 before = token.balanceOf(address(this));
        IERC3009(address(token))
            .receiveWithAuthorization(from, address(this), value, validAfter, validBefore, nonce, v, r, s);
        uint256 received = token.balanceOf(address(this)) - before;
        if (received == 0) revert DepositFailed();
        freeBalance[from] += received;
        emit Deposited(from, msg.sender, received);
    }

    /// @notice Withdraws from the caller's free balance. Money inside open envelopes is not withdrawable
    /// until the envelope is closed.
    /// @param amount Amount in base units.
    /// @param to Recipient.
    function withdraw(uint256 amount, address to) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 free = freeBalance[msg.sender];
        if (amount > free) revert InsufficientFreeBalance(free, amount);
        freeBalance[msg.sender] = free - amount;
        token.safeTransfer(to, amount);
        emit Withdrawn(msg.sender, to, amount);
    }

    // ---------------------------------------------------------------- envelopes

    /// @notice Opens an envelope for one task, moving `budget` out of the caller's free balance.
    /// @param agent Key allowed to sign intents. Must differ from the owner; should hold no funds.
    /// @param taskHash keccak256 of the task statement.
    /// @param budget Amount set aside, in base units. At most type(uint96).max.
    /// @param maxPerPayment Largest single payment. 0 < maxPerPayment <= budget.
    /// @param approvalThreshold Payments above this are queued for the owner; 0 disables the queue.
    /// @param expiresAt Expiry timestamp, in the future and at most 30 days out.
    /// @param scopes Allowed (payee, resourceId) pairs; resourceId 0 allows any resource at the payee.
    /// @param taskURI Where the task statement can be read (emitted only).
    /// @return id The new envelope's id.
    function openEnvelope(
        address agent,
        bytes32 taskHash,
        uint256 budget,
        uint256 maxPerPayment,
        uint256 approvalThreshold,
        uint64 expiresAt,
        Scope[] calldata scopes,
        string calldata taskURI
    ) external returns (uint256 id) {
        if (agent == address(0) || agent == msg.sender) revert InvalidAgent();
        if (budget == 0 || budget > type(uint96).max) revert InvalidBudget();
        uint256 free = freeBalance[msg.sender];
        if (budget > free) revert InsufficientFreeBalance(free, budget);
        if (maxPerPayment == 0 || maxPerPayment > budget) revert InvalidMaxPerPayment();
        if (expiresAt <= block.timestamp || expiresAt > block.timestamp + MAX_DURATION) {
            revert InvalidExpiry();
        }
        if (scopes.length > MAX_SCOPES) revert TooManyScopes();

        freeBalance[msg.sender] = free - budget;
        id = ++envelopeCount;
        envelopes[id] = Envelope({
            owner: msg.sender,
            agent: agent,
            taskHash: taskHash,
            budget: uint128(budget),
            spent: 0,
            maxPerPayment: uint128(maxPerPayment),
            approvalThreshold: approvalThreshold > type(uint128).max
                ? type(uint128).max
                : uint128(approvalThreshold),
            openedAt: uint64(block.timestamp),
            expiresAt: expiresAt,
            status: EnvelopeStatus.Open
        });
        envelopesOf[msg.sender].push(id);

        emit EnvelopeOpened(
            id,
            msg.sender,
            agent,
            taskHash,
            budget,
            maxPerPayment,
            envelopes[id].approvalThreshold,
            expiresAt,
            taskURI
        );
        for (uint256 i; i < scopes.length; ++i) {
            _setScope(id, scopes[i], true);
        }
    }

    /// @notice Adds `amount` from the caller's free balance to an open, unexpired envelope's budget.
    /// Never touches `spent`.
    /// @param id Envelope id.
    /// @param amount Amount in base units.
    function topUp(uint256 id, uint256 amount) external {
        Envelope storage e = _ownedOpen(id);
        if (amount == 0) revert ZeroAmount();
        uint256 free = freeBalance[msg.sender];
        if (amount > free) revert InsufficientFreeBalance(free, amount);
        uint256 newBudget = uint256(e.budget) + amount;
        if (newBudget > type(uint96).max) revert InvalidBudget();
        freeBalance[msg.sender] = free - amount;
        e.budget = uint128(newBudget);
        emit EnvelopeToppedUp(id, msg.sender, amount, newBudget);
    }

    /// @notice Allows or disallows one (payee, resourceId) pair on an open, unexpired envelope.
    /// @param id Envelope id.
    /// @param scope The pair.
    /// @param allowed True to allow, false to remove.
    function setScope(uint256 id, Scope calldata scope, bool allowed) external {
        _ownedOpen(id);
        _setScope(id, scope, allowed);
    }

    /// @notice Closes an envelope and returns `budget - spent` to the owner's free balance.
    /// The owner or the agent may close at any time; anyone may close after expiry.
    /// Queued intents on a closed envelope stay `Queued` in storage but can never be paid: `approve`
    /// records an EnvelopeNotOpen refusal and `reject` still works. UIs show them as void.
    /// @param id Envelope id.
    function closeEnvelope(uint256 id) external {
        Envelope storage e = envelopes[id];
        if (e.status != EnvelopeStatus.Open) revert EnvelopeNotOpen();
        if (msg.sender != e.owner && msg.sender != e.agent && block.timestamp < e.expiresAt) {
            revert NotAuthorizedToClose();
        }
        uint256 refund = uint256(e.budget) - e.spent;
        e.status = EnvelopeStatus.Closed;
        freeBalance[e.owner] += refund;
        emit EnvelopeClosed(id, e.spent, refund, msg.sender);
    }

    /// @notice Kill switch: refuses every payment on all of the caller's envelopes until `unfreeze`.
    function freeze() external {
        frozen[msg.sender] = true;
        emit Frozen(msg.sender);
    }

    /// @notice Lifts the caller's freeze.
    function unfreeze() external {
        frozen[msg.sender] = false;
        emit Unfrozen(msg.sender);
    }

    // ---------------------------------------------------------------- payments

    /// @notice Settles an agent-signed payment intent. Anyone may relay it.
    /// @dev Reverts only if the intent was already used, the signature is not the envelope's agent, the
    /// intent is not yet valid, or the relayer supplied too little gas for the transfer. Every policy
    /// failure is recorded as a refusal receipt instead, consuming the intent.
    /// @param intent The intent.
    /// @param signature The agent's EIP-712 signature over `intent`.
    /// @return status Paid, Refused or Queued.
    /// @return reason Why it was refused, or None.
    function settle(PaymentIntent calldata intent, bytes calldata signature)
        external
        nonReentrant
        returns (IntentStatus status, Reason reason)
    {
        bytes32 digest = hashIntent(intent);
        if (intentStatus[digest] != IntentStatus.None) revert IntentAlreadyUsed();
        Envelope storage e = envelopes[intent.envelopeId];
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err != ECDSA.RecoverError.NoError || e.agent == address(0) || signer != e.agent) {
            revert BadSignature();
        }
        // Not consumed: anyone relaying a time-gated intent early must not be able to destroy it.
        if (block.timestamp < intent.validAfter) revert IntentNotYetValid();

        reason = _check(e, intent, true);
        if (reason != Reason.None) {
            _recordRefusal(digest, intent, reason);
            return (IntentStatus.Refused, reason);
        }
        if (e.approvalThreshold != 0 && intent.amount > e.approvalThreshold) {
            intentStatus[digest] = IntentStatus.Queued;
            queued[digest] = intent;
            queuedReceiptIndex[digest] = receipts[intent.envelopeId].length;
            _pushReceipt(intent, IntentStatus.Queued, Reason.None);
            emit PaymentQueued(
                intent.envelopeId, digest, intent.payee, intent.amount, intent.resourceId, intent.quoteHash
            );
            return (IntentStatus.Queued, Reason.None);
        }
        return _pay(e, digest, intent, receipts[intent.envelopeId].length, true);
    }

    /// @notice Approves a queued intent. Re-checks everything except the intent's validity window, then pays.
    /// A failed re-check records a refusal instead of reverting.
    /// @param digest The queued intent's digest.
    /// @return status Paid or Refused.
    /// @return reason Why it was refused, or None.
    function approve(bytes32 digest) external nonReentrant returns (IntentStatus status, Reason reason) {
        PaymentIntent memory intent = _queuedOwnedBy(digest);
        Envelope storage e = envelopes[intent.envelopeId];
        uint256 idx = queuedReceiptIndex[digest];
        delete queued[digest];
        emit PaymentApproved(intent.envelopeId, digest, msg.sender);

        reason = _check(e, intent, false);
        if (reason != Reason.None) {
            intentStatus[digest] = IntentStatus.Refused;
            _updateReceipt(intent.envelopeId, idx, IntentStatus.Refused, reason);
            emit PaymentRefused(intent.envelopeId, digest, intent.payee, intent.amount, reason);
            return (IntentStatus.Refused, reason);
        }
        return _pay(e, digest, intent, idx, false);
    }

    /// @notice Rejects a queued intent, recording `RejectedByOwner`.
    /// @param digest The queued intent's digest.
    function reject(bytes32 digest) external {
        PaymentIntent memory intent = _queuedOwnedBy(digest);
        delete queued[digest];
        intentStatus[digest] = IntentStatus.Rejected;
        _updateReceipt(
            intent.envelopeId, queuedReceiptIndex[digest], IntentStatus.Rejected, Reason.RejectedByOwner
        );
        emit PaymentRejected(intent.envelopeId, digest, msg.sender);
    }

    // ---------------------------------------------------------------- views

    /// @notice EIP-712 digest of an intent, as the agent signs it.
    function hashIntent(PaymentIntent calldata i) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    PAYMENT_INTENT_TYPEHASH,
                    i.envelopeId,
                    i.payee,
                    i.amount,
                    i.resourceId,
                    i.quoteHash,
                    i.nonce,
                    i.validAfter,
                    i.validBefore
                )
            )
        );
    }

    /// @notice This contract's EIP-712 domain separator (name "Earmark", version "1").
    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice Full envelope record.
    function getEnvelope(uint256 id) external view returns (Envelope memory) {
        return envelopes[id];
    }

    /// @notice Budget still spendable: `budget - spent` while open and unexpired, 0 otherwise.
    /// After expiry the unspent amount is refunded by `closeEnvelope`.
    function remaining(uint256 id) external view returns (uint256) {
        Envelope storage e = envelopes[id];
        if (e.status != EnvelopeStatus.Open || block.timestamp >= e.expiresAt) return 0;
        return uint256(e.budget) - e.spent;
    }

    /// @notice Number of receipts stored for an envelope.
    function receiptCount(uint256 id) external view returns (uint256) {
        return receipts[id].length;
    }

    /// @notice A page of an envelope's receipts, oldest first.
    /// @param id Envelope id.
    /// @param offset Index of the first receipt.
    /// @param limit Most receipts to return.
    function getReceipts(uint256 id, uint256 offset, uint256 limit)
        external
        view
        returns (Receipt[] memory page)
    {
        Receipt[] storage all = receipts[id];
        if (offset >= all.length) return page;
        uint256 end = limit > all.length - offset ? all.length : offset + limit;
        page = new Receipt[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            page[i - offset] = all[i];
        }
    }

    /// @notice Ids of every envelope an owner has opened.
    function envelopeIdsOf(address owner) external view returns (uint256[] memory) {
        return envelopesOf[owner];
    }

    /// @notice The stored intent behind a queued digest (empty once approved or rejected).
    function queuedIntent(bytes32 digest) external view returns (PaymentIntent memory) {
        return queued[digest];
    }

    /// @notice Key under which a (payee, resourceId) pair is stored in `inScope`.
    function scopeKey(address payee, bytes32 resourceId) public pure returns (bytes32) {
        return keccak256(abi.encode(payee, resourceId));
    }

    // ---------------------------------------------------------------- internals

    /// @dev Policy checks in the documented order. `checkWindow` is false when an owner approves.
    /// `validAfter` is enforced earlier, in `settle`, by reverting.
    function _check(Envelope storage e, PaymentIntent memory i, bool checkWindow)
        internal
        view
        returns (Reason)
    {
        if (e.status != EnvelopeStatus.Open) return Reason.EnvelopeNotOpen;
        if (frozen[e.owner]) return Reason.OwnerFrozen;
        if (block.timestamp >= e.expiresAt) return Reason.EnvelopeExpired;
        if (checkWindow && block.timestamp >= i.validBefore) return Reason.IntentExpired;
        if (i.amount == 0) return Reason.ZeroAmount;
        if (
            !inScope[i.envelopeId][scopeKey(i.payee, i.resourceId)]
                && !inScope[i.envelopeId][scopeKey(i.payee, 0)]
        ) {
            return Reason.NotInScope;
        }
        if (i.amount > e.maxPerPayment) return Reason.ExceedsPerPayment;
        if (i.amount > uint256(e.budget) - e.spent) return Reason.ExceedsBudget;
        return Reason.None;
    }

    /// @dev Books the payment, then transfers. A failed transfer is undone and recorded as TransferFailed.
    /// `fresh` pushes a new receipt (settle); otherwise the queued receipt at `idx` is updated (approve).
    function _pay(Envelope storage e, bytes32 digest, PaymentIntent memory i, uint256 idx, bool fresh)
        internal
        returns (IntentStatus, Reason)
    {
        e.spent += uint128(i.amount); // amount <= budget - spent <= uint96 max, checked in _check
        intentStatus[digest] = IntentStatus.Paid;
        if (fresh) _pushReceipt(i, IntentStatus.Paid, Reason.None);
        else _updateReceipt(i.envelopeId, idx, IntentStatus.Paid, Reason.None);

        if (_tryTransfer(i.payee, i.amount)) {
            emit PaymentExecuted(i.envelopeId, digest, i.payee, i.amount, i.resourceId, i.quoteHash);
            return (IntentStatus.Paid, Reason.None);
        }
        e.spent -= uint128(i.amount);
        intentStatus[digest] = IntentStatus.Refused;
        _updateReceipt(i.envelopeId, idx, IntentStatus.Refused, Reason.TransferFailed);
        emit PaymentRefused(i.envelopeId, digest, i.payee, i.amount, Reason.TransferFailed);
        return (IntentStatus.Refused, Reason.TransferFailed);
    }

    /// @dev Calls token.transfer with exactly TRANSFER_GAS and reports success without reverting.
    /// Reverts with InsufficientGas unless the full stipend can be forwarded, so a relayer cannot starve
    /// the transfer (directly, or through the token's proxy) to burn a valid intent as TransferFailed.
    /// Copies at most 32 bytes of return data.
    function _tryTransfer(address to, uint256 amount) internal returns (bool ok) {
        bytes memory data = abi.encodeCall(IERC20.transfer, (to, amount));
        address t = address(token);
        uint256 stipend = TRANSFER_GAS;
        if (gasleft() < stipend + stipend / 63 + 10_000) revert InsufficientGas();
        bool success;
        uint256 retSize;
        uint256 retWord;
        assembly ("memory-safe") {
            success := call(stipend, t, 0, add(data, 0x20), mload(data), 0, 0x20)
            retSize := returndatasize()
            retWord := mload(0)
        }
        ok = success && (retSize == 0 || (retSize >= 32 && retWord == 1));
    }

    function _recordRefusal(bytes32 digest, PaymentIntent calldata i, Reason reason) internal {
        intentStatus[digest] = IntentStatus.Refused;
        _pushReceipt(i, IntentStatus.Refused, reason);
        emit PaymentRefused(i.envelopeId, digest, i.payee, i.amount, reason);
    }

    function _pushReceipt(PaymentIntent memory i, IntentStatus status, Reason reason) internal {
        receipts[i.envelopeId].push(
            Receipt({
                payee: i.payee,
                amount: i.amount > type(uint96).max ? type(uint96).max : uint96(i.amount),
                resourceId: i.resourceId,
                quoteHash: i.quoteHash,
                timestamp: uint64(block.timestamp),
                blockNumber: uint64(block.number),
                status: status,
                reason: reason
            })
        );
    }

    /// @dev Moves a receipt to its final state and stamps the block where that happened.
    function _updateReceipt(uint256 id, uint256 idx, IntentStatus status, Reason reason) internal {
        Receipt storage r = receipts[id][idx];
        r.status = status;
        r.reason = reason;
        r.timestamp = uint64(block.timestamp);
        r.blockNumber = uint64(block.number);
    }

    function _setScope(uint256 id, Scope calldata s, bool allowed) internal {
        if (s.payee == address(0)) revert ZeroAddress();
        inScope[id][scopeKey(s.payee, s.resourceId)] = allowed;
        emit ScopeSet(id, s.payee, s.resourceId, allowed);
    }

    function _ownedOpen(uint256 id) internal view returns (Envelope storage e) {
        e = envelopes[id];
        if (e.owner != msg.sender) revert NotEnvelopeOwner();
        if (e.status != EnvelopeStatus.Open) revert EnvelopeNotOpen();
        if (block.timestamp >= e.expiresAt) revert EnvelopeExpired();
    }

    function _queuedOwnedBy(bytes32 digest) internal view returns (PaymentIntent memory intent) {
        if (intentStatus[digest] != IntentStatus.Queued) revert NotQueued();
        intent = queued[digest];
        if (envelopes[intent.envelopeId].owner != msg.sender) revert NotEnvelopeOwner();
    }

    function _pull(address from, uint256 amount) internal returns (uint256 received) {
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(from, address(this), amount);
        received = token.balanceOf(address(this)) - before;
    }
}
