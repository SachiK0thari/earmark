// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title IEarmark
/// @notice Types, events and errors for Earmark: funded, per-task spending envelopes for AI agents.
interface IEarmark {
    enum EnvelopeStatus {
        None,
        Open,
        Closed
    }

    enum IntentStatus {
        None,
        Paid,
        Refused,
        Queued,
        Rejected
    }

    enum Reason {
        None,
        EnvelopeNotOpen,
        OwnerFrozen,
        EnvelopeExpired,
        IntentExpired,
        ZeroAmount,
        NotInScope,
        ExceedsPerPayment,
        ExceedsBudget,
        TransferFailed,
        RejectedByOwner
    }

    struct Envelope {
        address owner;
        address agent; // signing key; never holds funds
        bytes32 taskHash; // keccak256 of the task statement
        uint128 budget; // set aside at open, plus any top-ups
        uint128 spent;
        uint128 maxPerPayment;
        uint128 approvalThreshold; // amounts above this are queued; 0 = disabled
        uint64 openedAt;
        uint64 expiresAt;
        EnvelopeStatus status;
    }

    /// @dev resourceId 0 means any resource at this payee.
    struct Scope {
        address payee;
        bytes32 resourceId;
    }

    struct PaymentIntent {
        uint256 envelopeId;
        address payee;
        uint256 amount;
        bytes32 resourceId; // keccak256(origin + pathname) of the paid resource
        bytes32 quoteHash; // hash of the merchant's x402 quote
        bytes32 nonce; // random
        uint64 validAfter; // valid from this timestamp (inclusive)
        uint64 validBefore; // valid until this timestamp (exclusive)
    }

    /// @dev Packed into 4 slots. `amount` saturates at type(uint96).max for refused oversize intents.
    struct Receipt {
        address payee;
        uint96 amount;
        bytes32 resourceId;
        bytes32 quoteHash;
        uint64 timestamp;
        uint64 blockNumber;
        IntentStatus status;
        Reason reason;
    }

    event Deposited(address indexed owner, address indexed payer, uint256 amount);
    event Withdrawn(address indexed owner, address indexed to, uint256 amount);
    event EnvelopeOpened(
        uint256 indexed envelopeId,
        address indexed owner,
        address indexed agent,
        bytes32 taskHash,
        uint256 budget,
        uint256 maxPerPayment,
        uint256 approvalThreshold,
        uint64 expiresAt,
        string taskURI
    );
    event EnvelopeToppedUp(
        uint256 indexed envelopeId, address indexed owner, uint256 amount, uint256 newBudget
    );
    event ScopeSet(uint256 indexed envelopeId, address indexed payee, bytes32 resourceId, bool allowed);
    event PaymentExecuted(
        uint256 indexed envelopeId,
        bytes32 indexed digest,
        address indexed payee,
        uint256 amount,
        bytes32 resourceId,
        bytes32 quoteHash
    );
    event PaymentRefused(
        uint256 indexed envelopeId,
        bytes32 indexed digest,
        address indexed payee,
        uint256 amount,
        Reason reason
    );
    event PaymentQueued(
        uint256 indexed envelopeId,
        bytes32 indexed digest,
        address indexed payee,
        uint256 amount,
        bytes32 resourceId,
        bytes32 quoteHash
    );
    event PaymentApproved(uint256 indexed envelopeId, bytes32 indexed digest, address indexed owner);
    event PaymentRejected(uint256 indexed envelopeId, bytes32 indexed digest, address indexed owner);
    event EnvelopeClosed(
        uint256 indexed envelopeId, uint256 spent, uint256 refunded, address indexed closedBy
    );
    event Frozen(address indexed owner);
    event Unfrozen(address indexed owner);

    error TokenHasNoCode();
    error ZeroAddress();
    error ZeroAmount();
    error InsufficientFreeBalance(uint256 available, uint256 requested);
    error InvalidAgent();
    error InvalidBudget();
    error InvalidMaxPerPayment();
    error InvalidExpiry();
    error TooManyScopes();
    error NotEnvelopeOwner();
    error NotAuthorizedToClose();
    error EnvelopeNotOpen();
    error IntentAlreadyUsed();
    error BadSignature();
    error NotQueued();
    error InsufficientGas();
    error IntentNotYetValid();
    error EnvelopeExpired();
    error DepositFailed();
}
