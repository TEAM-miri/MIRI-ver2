import asyncio

import pytest
from fastapi import HTTPException

from backend.services.inference_queue import InferenceQueue


async def wait_until(predicate):
    async with asyncio.timeout(1):
        while not predicate():
            await asyncio.sleep(0)


def test_fifo_and_queue_full():
    async def scenario():
        queue = InferenceQueue()
        order = []
        async def worker(number):
            async with queue.slot(1, 2, 1):
                order.append(number)
        async with queue.slot(1, 2, 1):
            first = asyncio.create_task(worker(1))
            await wait_until(lambda: len(queue.waiters) == 1)
            second = asyncio.create_task(worker(2))
            await wait_until(lambda: len(queue.waiters) == 2)
            with pytest.raises(HTTPException) as error:
                async with queue.slot(1, 2, 1):
                    pytest.fail('Full queue must reject')
            assert error.value.status_code == 503
        await asyncio.gather(first, second)
        assert order == [1, 2]
        assert queue.active == 0 and not queue.waiters
    asyncio.run(scenario())


@pytest.mark.parametrize('cancel_running', [False, True])
def test_cancellation_allows_next_request(cancel_running):
    async def scenario():
        queue = InferenceQueue()
        started = asyncio.Event()
        async def blocked():
            async with queue.slot(1, 2, 1):
                started.set()
                await asyncio.Event().wait()
        running = asyncio.create_task(blocked())
        await started.wait()
        waiting = asyncio.create_task(blocked())
        await wait_until(lambda: len(queue.waiters) == 1)
        victim = running if cancel_running else waiting
        victim.cancel()
        with pytest.raises(asyncio.CancelledError):
            await victim
        survivor = waiting if cancel_running else running
        survivor.cancel()
        with pytest.raises(asyncio.CancelledError):
            await survivor
        async with queue.slot(1, 2, 1):
            assert queue.active == 1
        assert queue.active == 0 and not queue.waiters
    asyncio.run(scenario())


def test_wait_timeout_removes_ticket():
    async def scenario():
        queue = InferenceQueue()
        async with queue.slot(1, 1, 1):
            with pytest.raises(HTTPException) as error:
                async with queue.slot(1, 1, 0.01):
                    pytest.fail('Must time out')
            assert error.value.status_code == 503
            assert not queue.waiters and queue.active == 1
        assert queue.active == 0
    asyncio.run(scenario())


def test_parallel_limit_and_failure_release():
    async def scenario():
        queue = InferenceQueue()
        async with queue.slot(2, 0, 1):
            with pytest.raises(RuntimeError):
                async with queue.slot(2, 0, 1):
                    assert queue.active == 2
                    raise RuntimeError('worker failed')
            assert queue.active == 1
        assert queue.active == 0
    asyncio.run(scenario())
