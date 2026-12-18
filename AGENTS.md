# Code rules

In a JSDoc or docblock, state what the function does, its inputs and outputs, and how it is used. In any other comment, state only why the straightforward alternative was not taken, or the constraint that binds the code. Delete a comment that restates the implementation, also in code you did not write.

Change a generated file by changing its source and regenerating it.

# Conversation tools

Give each thing the user acts on one conversation tool that takes the operation as an argument, and let the server route the operation. Put a new operation on the tool for its thing. Judge what counts as one thing by whether the operations share their target and their confirmation. When a tool's description has to send the model to another tool, merge the two. Before merging tools, read the list of tools kept apart in `docs/design-decisions.md`, and do not merge a pair listed there.
